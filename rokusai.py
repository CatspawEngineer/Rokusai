"""Rokusai: cross-platform PC/SC writer for XYZA 240x240 six-color displays."""
import os, sys, json
from pathlib import Path
import ctypes as c
from time import sleep

D, P, W = c.c_uint32, c.c_void_p, c.c_wchar_p
WINDOWS = sys.platform == 'win32'
READER_DEFAULT = "Circle USBNFC4 0"
READER = os.environ.get('ROKUSAI_READER', '')

if WINDOWS:
    dll = c.WinDLL('winscard.dll')
    reader_type = W
    suffix = 'W'
else:
    # macOS ships PC/SC Lite. Linux uses the same API and is useful for
    # development, so accept its usual library name as well.
    library = 'libpcsclite.dylib' if sys.platform == 'darwin' else 'libpcsclite.so.1'
    dll = c.CDLL(library)
    reader_type = P
    suffix = ''

class State(c.Structure):
    _fields_ = [('reader', reader_type), ('user', P), ('current', D), ('event', D),
                ('length', D), ('atr', c.c_ubyte * 36)]

def bind(name, *args):
    f = getattr(dll, 'SCard'+name)
    f.argtypes, f.restype = args, D
    return f

start = bind('EstablishContext', D, P, P, c.POINTER(P))
readers = bind('ListReaders'+suffix, P, P, reader_type, c.POINTER(D))
status = bind('GetStatusChange'+suffix, P, D, c.POINTER(State), D)
release = bind('ReleaseContext', P)
free_memory = getattr(dll, 'SCardFreeMemory', None)
if free_memory:
    free_memory.argtypes, free_memory.restype = [P, P], D

def check(code):
    if code:
        msg = {5:'Access denied. Run from a local Windows terminal outside the sandbox.',
               0x8010002e:'No PC/SC reader. Connect USB reader and retry.',
               0x8010001d:'Smart Card service unavailable.',
               0x8010001e:'Smart Card service stopped.'}
        raise SystemExit(f'PC/SC 0x{code:08X} '+msg.get(code,'Check reader and driver.'))


def list_readers(ctx):
    """Return PC/SC reader names, regardless of the platform string ABI."""
    if WINDOWS:
        size = D(0)
        code = readers(ctx, None, None, c.byref(size))
        if code not in (0, 0x80100008):  # SCARD_E_INSUFFICIENT_BUFFER
            check(code)
        buf = c.create_unicode_buffer(size.value)
        check(readers(ctx, None, buf, c.byref(size)))
        return [name for name in buf[:size.value].split('\0') if name]
    size = D(0)
    code = readers(ctx, None, None, c.byref(size))
    if code not in (0, 0x80100008):  # SCARD_E_INSUFFICIENT_BUFFER
        check(code)
    buf = c.create_string_buffer(size.value)
    check(readers(ctx, None, buf, c.byref(size)))
    return [name.decode('utf-8') for name in buf.raw[:size.value].split(b'\0') if name]


def choose_reader(available, preferred=None):
    """Choose a configured reader, the known default, or the only reader."""
    preferred = preferred or READER or READER_DEFAULT
    if preferred in available:
        return preferred
    if len(available) == 1:
        return available[0]
    if not available:
        raise RuntimeError('PC/SCリーダーが見つかりません。接続とドライバーを確認してください')
    raise RuntimeError('リーダーを特定できません。ROKUSAI_READER に名前を指定してください: '
                       + ', '.join(available))


def reader_value(name):
    """Convert a reader name to the platform PC/SC string argument."""
    if WINDOWS:
        return name
    # Keep the c_char_p object alive through the native call.
    return c.cast(c.c_char_p(name.encode('utf-8')), P)


def available_readers():
    """List readers through a short-lived PC/SC context for the WebUI."""
    ctx = P()
    check(start(0, None, None, c.byref(ctx)))
    try:
        return list_readers(ctx)
    finally:
        code = release(ctx)
        if code:
            log(f'SCardReleaseContext 0x{code:08X}')


def uid_from_atr(atr):
    if len(atr) != 11 or atr[:5] != bytes.fromhex("3B 86 80 01 90") or atr[9] != 0:
        raise RuntimeError("XYZA absent or unexpected ATR")
    checksum = 0
    for byte in atr[1:]:
        checksum ^= byte
    if checksum:
        raise RuntimeError("ATR checksum mismatch")
    return atr[5:9]

connect = bind("Connect"+suffix, P, reader_type, D, D, c.POINTER(P), c.POINTER(D))
disconnect = bind("Disconnect", P, D)

def observe(ctx, reader=None):
    name = reader or READER
    s = State(reader=reader_value(name))
    check(status(ctx, 0, c.byref(s), 1))
    if s.event & 12:
        raise SystemExit("Reader unavailable")
    return bytes(s.atr[:s.length]) if s.event & 32 else b""

class PCI(c.Structure):
    _fields_ = [('protocol', D), ('length', D)]

send = bind('Transmit', P, c.POINTER(PCI), P, D, P, P, c.POINTER(D))
query = bytes.fromhex('F0 DE 00 00 01')
CONFIG = bytes.fromhex(
    'A0 07 F0 07 60 00 F0 00 F0 A1 07 01 FF FF FF FF FF FF '
    'B1 01 21 B2 01 14 B3 01 00 C0 04 20 1E A0 01 C1 04 00 00 00 00 '
    'D1 07 01 20 00 00 00 00 00 E0 0E 46 E0 00 80 01 81 02 83 03 82 05 86 07 85')
INFO = bytes.fromhex('00 D1 00 00 00')
REFRESH = bytes.fromhex('F0 D4 85 80 00')
OK = bytes.fromhex('90 00')

def validate(obj):
    if not isinstance(obj,dict) or any(obj.get(k)!=v for k,v in
            dict(width=240,height=240,mode='D2',planeBytes=7200,map=[0,1,3,2,5,6]).items()):
        raise ValueError('Expected Rokusai 240x240 D2 and default palette')
    packets = obj.get('packets')
    if not isinstance(packets,list) or len(packets)!=116:
        raise ValueError('Expected 116 packets')
    result = []
    for index,h in enumerate(packets):
        p,i = divmod(index,29)
        header = bytes([240,210,p,i,250])
        if not isinstance(h,str) or len(h)!=510:
            raise ValueError(f'Invalid size at {index}')
        cmd = bytes.fromhex(h)
        if len(cmd)!=255 or cmd[:5]!=header:
            raise ValueError(f'Invalid D2 header at {index}')
        payload = cmd[5:]
        if i==28 and payload[200:]!=bytes([1])*50:
            raise ValueError(f'Invalid padding at {index}')
        if any(b>>4 not in (0,1,2,3,5,6) or b&15 not in (0,1,2,3,5,6) for b in payload):
            raise ValueError(f'Invalid pixel at {index}')
        result.append(header+payload)
    return result

from datetime import datetime
from time import perf_counter
PROFILES={'long':(500,10,100,2000),'paced':(500,10,100,500),'refresh':(0,0,0,500),'old':(0,0,0,0)}
timing=PROFILES['paced']
logfile=None
def log(line):
    line=datetime.now().isoformat(timespec='milliseconds')+' '+str(line)
    print(line,flush=True)
    if logfile:
        try:
            with logfile.open('a',encoding='utf8') as stream: print(line,file=stream)
        except OSError as err: print('Log error:',err,flush=True)

class DeviceIOError(RuntimeError):
    """Windows ERROR_IO_DEVICE from SCardTransmit."""

RETRY_D4=bytes.fromhex('F0 D4 85 00 00')
class RetryCandidate(RuntimeError):
    def __init__(self,uid):
        self.uid=uid
        super().__init__('D4応答なし、DEが29回すべて01。実機を確認してください')

def transfer(exchange,packets,write,uid,wait=sleep,retry_uid=None):
    retry=retry_uid is not None
    if retry and (uid!=retry_uid or packets or not write):
        raise RuntimeError('Retry target mismatch')
    def tx(cmd,label):
        t=perf_counter()
        log(label+' TX '+cmd[:5].hex(' ').upper())
        try:
            response=exchange(cmd)
        except DeviceIOError as err:
            raise DeviceIOError(f'{label} SCardTransmit {1000*(perf_counter()-t):.1f} ms: {err}') from err
        except (Exception,SystemExit) as err:
            raise RuntimeError(f'{label} SCardTransmit {1000*(perf_counter()-t):.1f} ms: {err}') from err
        shown=response[-2:] if cmd==INFO else response
        log(f'{label} {1000*(perf_counter()-t):.1f} ms RX: '+(shown.hex(' ').upper() or 'empty'))
        if response[-2:]!=OK:
            raise RuntimeError(label+' SW='+response[-2:].hex())
        return response[:-2]
    if timing[0]: wait(timing[0]/1000)
    if len(uid)!=4 or tx(INFO,'D1')!=CONFIG[:35]+uid+CONFIG[39:]:
        raise RuntimeError('Device config mismatch')
    if not write:
        print('Device matched. No image sent.')
        return
    for idx,cmd in enumerate(packets):
        gap=timing[2 if idx%29==0 else 1]
        if idx and gap: wait(gap/1000)
        tx(cmd,f'D2 {idx+1:03}/116 plane={cmd[2]} packet={cmd[3]}')
        state.update(count=idx+1,msg=f'画像転送中 {idx+1} / 116 パケット')
    state.update(msg='更新前の待機中')
    ones=0
    if timing[3]: wait(timing[3]/1000)
    missing=False
    busy_seen=False
    try:
        if retry:
            if tx(query,'DE before retry')!=bytes([1]):
                raise RuntimeError('状態が変わったため再試行を中止')
            tx(RETRY_D4,'D4 manual retry')
        else:
            tx(REFRESH,'D4 refresh')
    except DeviceIOError as err:
        missing=True
        log(f'{err} | D4 unconfirmed; no retransmit')
    prefix='D4応答なし ・ 再送せず確認中' if missing else '画面更新中'
    poll_start=perf_counter()
    for sec in range(1,61):
        state.update(msg=f'{prefix} ・ 状態確認開始から{int(perf_counter()-poll_start)}秒経過　動かさないでください')
        wait(1)
        if missing and (sec<3 or sec%2==0):
            continue
        try:
            reply=tx(query,f'DE poll {sec}')
            if reply not in (bytes([0]),bytes([1])):
                raise RuntimeError('Unknown status. Check display.')
        except DeviceIOError as err:
            log(str(err))
            continue
        except (RuntimeError,SystemExit) as err:
            log(str(err))
            for left in range(35-sec,0,-1):
                state.update(msg=f'通信停止 ・ 更新の可能性あり。あと{left}秒は動かさないでください')
                wait(1)
            raise RuntimeError(f'DE unavailable: {err}') from err
        if reply==bytes([0]):
            if (missing or retry) and not busy_seen:
                if sec<35:
                    continue
                raise RuntimeError('更新指示後に00のみ観測。今回の更新は未確認')
            log('Status 00. Verify image visually.')
            return missing
        busy_seen=True
        ones+=1
    if missing and not retry and len(packets)==116 and ones==29:
        raise RetryCandidate(uid)
    raise RuntimeError('DEで完了を確認できませんでした')

def run(packets,write,retry_uid=None,reader_name=None):
    ctx,card,proto=P(),P(),D()
    check(start(0,None,None,c.byref(ctx)))
    try:
        reader = choose_reader(list_readers(ctx), reader_name)
        log('Using PC/SC reader: '+reader)
        atr=observe(ctx, reader)
        uid=uid_from_atr(atr)
        check(connect(ctx,reader_value(reader),1,2,c.byref(card),c.byref(proto)))
        try:
            if proto.value!=2 or observe(ctx, reader)!=atr:
                raise RuntimeError('Protocol or ATR mismatch')
            pci=PCI(2,c.sizeof(PCI))
            def exchange(cmd):
                buf=c.create_string_buffer(cmd,len(cmd))
                rx=c.create_string_buffer(258)
                size=D(len(rx))
                code=send(card,c.byref(pci),buf,len(cmd),None,rx,c.byref(size))
                if code==0x45D:
                    raise DeviceIOError('PC/SC 0x0000045D')
                check(code)
                return rx.raw[:size.value]
            try:
                result = transfer(exchange,packets,write,uid,retry_uid=retry_uid)
            except RetryCandidate as err:
                err.reader = reader
                raise
            return result, reader
        finally:
            code=disconnect(card,0)
            if code: log(f'SCardDisconnect 0x{code:08X}')
    finally:
        code=release(ctx)
        if code: log(f'SCardReleaseContext 0x{code:08X}')


WEB=Path(__file__).resolve().parent / "web"
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading, webbrowser

gate=threading.Lock()
state=dict(retry=None,busy=False,count=0,msg='キーホルダーを載せて「接続確認」を押してください。')

def make_packets(data):
    if len(data)!=28800:
        raise ValueError('length')
    packets=[]
    for plane in range(4):
        part=data[plane*7200:(plane+1)*7200]
        for i in range(29):
            cmd=bytes([240,210,plane,i,250])+part[i*250:i*250+250].ljust(250,bytes([1]))
            packets.append(cmd.hex())
    return validate(dict(width=240,height=240,mode='D2',planeBytes=7200,map=[0,1,3,2,5,6],packets=packets))

ticket=None

def worker(packets,profile,retry_uid=None,reader_name=None):
    global ticket
    retry=retry_uid is not None
    token=None
    global timing,logfile
    timing=PROFILES[profile]
    logfile=Path(__file__).with_name(datetime.now().strftime('rokusai-%Y%m%d-%H%M%S-%f.log'))
    started=perf_counter()
    log(f'{profile} delays_ms={timing} write={bool(packets)} manual_retry={retry}')
    try:
        recovered, selected_reader=run(packets,bool(packets) or retry,retry_uid,reader_name)
        msg='更新完了 ・ 本体の表示を確認してください' if packets else '照合成功 ・ PC/SCリーダーとXYZAを確認しました'
        if retry:
            msg='手動再試行 ・ DE 01→00 を確認。実機の表示を確認してください'
        elif recovered:
            msg='D4応答なし ・ DE 01→00 を確認。実機の表示を確認してください'
    except RetryCandidate as e:
        token=logfile.stem
        ticket=(token,e.uid,perf_counter()+120,getattr(e,'reader',reader_name))
        msg=str(e)+'。一度も点滅しなかった場合のみ、2分以内に手動再試行できます。'
    except (Exception,SystemExit) as e:
        msg='停止 ・ '+str(e)+'　再送前に実機を確認してください'
    if packets and state['count']==116 and '停止' in msg:
        msg+=' ・ 更新結果不明。点滅中は動かさず、自動再送なし。'
    log(f"{msg} D2_OK={state['count']}/116 total_ms={(perf_counter()-started)*1000:.0f}")
    msg+=' ｜ '+logfile.name
    state.update(msg=msg,busy=False,retry=token)
    gate.release()

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def reply(self,status,data=b'',mime='text/plain'):
        self.send_response(status)
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Frame-Options','DENY')
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):
        if self.headers.get('Host')!=host:return self.reply(403)
        assets={'/':('index.html','text/html'),'/app.js':('app.js','text/javascript'),'/style.css':('style.css','text/css')}
        if self.path in assets:
            name,mime=assets[self.path]
            return self.reply(200,(WEB/name).read_bytes(),mime+'; charset=utf-8')
        if self.path=='/state':
            snapshot=state.copy()
            active=ticket
            if not active or perf_counter()>=active[2]:
                snapshot['retry']=None
            return self.reply(200,json.dumps(snapshot).encode(),'application/json')
        if self.path=='/readers':
            try:
                data=json.dumps({'readers':available_readers()},ensure_ascii=False).encode()
            except (Exception,SystemExit) as err:
                return self.reply(503,json.dumps({'error':str(err)},ensure_ascii=False).encode(),'application/json')
            return self.reply(200,data,'application/json; charset=utf-8')
        self.reply(404)
    def do_POST(self):
        global ticket
        if (self.headers.get('Host')!=host or self.headers.get('Origin')!='http://'+host
            or self.headers.get('X-XYZA')!='v62'):return self.reply(403)
        if self.path not in ('/check','/write','/retry'):return self.reply(404)
        profile=self.headers.get('X-Timing','')
        if profile not in PROFILES:return self.reply(400)
        n=28800 if self.path=='/write' else 0
        if self.headers.get('Content-Length')!=str(n):return self.reply(400)
        try: packets=make_packets(self.rfile.read(n)) if n else []
        except ValueError:return self.reply(400)
        if not gate.acquire(False):return self.reply(409)
        retry_uid=None
        reader_name=self.headers.get('X-Reader','').strip() or None
        if self.path=='/retry':
            if not ticket or self.headers.get('X-No-Flash')!=ticket[0] or perf_counter()>=ticket[2]:
                gate.release()
                return self.reply(409)
            retry_uid=ticket[1]
            reader_name=ticket[3]
            profile='long'
        ticket=None
        state.update(retry=None,busy=True,count=0,msg='対象機器を照合中…')
        threading.Thread(target=worker,args=(packets,profile,retry_uid,reader_name)).start()
        self.reply(202)

if __name__=='__main__':
    host='127.0.0.1:18764'
    with ThreadingHTTPServer(('127.0.0.1',18764),Handler) as server:
        print('http://'+host+'  | Ctrl+C to stop after transfer')
        webbrowser.open('http://'+host)
        try:server.serve_forever()
        except KeyboardInterrupt:pass
