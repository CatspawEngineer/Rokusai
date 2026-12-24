import unittest
from unittest.mock import patch
import rokusai as r


class TestRokusai(unittest.TestCase):
    def setUp(self):
        self.uid = bytes.fromhex('12 34 56 78')
        self.cfg = r.CONFIG[:35] + self.uid + r.CONFIG[39:]
        self.packets = r.make_packets(bytes([0x32]) * 28800)
        self.sent = []
        self.no_log = patch.object(r, 'log')
        self.no_log.start()
        self.addCleanup(self.no_log.stop)

    def test_default_and_elapsed(self):
        self.assertEqual(r.timing, (500, 10, 100, 500))
        clock = [0.0]
        messages = []
        def wait(seconds):
            if seconds == 1:
                messages.append(r.state['msg'])
            clock[0] += seconds
        with patch.object(r, 'perf_counter', lambda: clock[0]), patch.dict(r.state):
            r.transfer(self.exchange, self.packets, True, self.uid, wait)
        self.assertEqual(len(messages), 28)
        self.assertIn('0秒経過', messages[0])
        self.assertIn('27秒経過', messages[-1])
        self.assertNotIn('/ 60', ''.join(messages))

    def test_atr(self):
        atr = bytes.fromhex('3B 86 80 01 90 12 34 56 78 00 9F')
        self.assertEqual(r.uid_from_atr(atr), self.uid)
        for bad in (b'', atr[:-1]+bytes([0])):
            with self.assertRaises(RuntimeError):
                r.uid_from_atr(bad)

    def test_reader_selection(self):
        self.assertEqual(r.choose_reader(['Circle USBNFC4 0', 'Other']), 'Circle USBNFC4 0')
        self.assertEqual(r.choose_reader(['Other']), 'Other')
        self.assertEqual(r.choose_reader(['A', 'B'], 'B'), 'B')
        with self.assertRaises(RuntimeError):
            r.choose_reader(['A', 'B'])

    def test_packets(self):
        self.assertEqual(len(self.packets), 116)
        for k, packet in enumerate(self.packets):
            plane, i = divmod(k,29)
            self.assertEqual(packet[:5], bytes([240,210,plane,i,250]))
            self.assertEqual(len(packet),255)
            if i==28:
                self.assertEqual(packet[-50:],bytes([1])*50)

    def test_invalid_pixels(self):
        for data in (bytes(28799),bytes([0x47])*28800):
            with self.assertRaises(ValueError):
                r.make_packets(data)

    def exchange(self, cmd):
        self.sent.append(cmd)
        if cmd==r.INFO:
            return self.cfg+r.OK
        if cmd==r.query:
            return bytes([int(self.sent.count(cmd)<28)])+r.OK
        return r.OK

    def test_mismatched_uid(self):
        with self.assertRaises(RuntimeError):
            r.transfer(self.exchange,self.packets,True,bytes(4),lambda _:None)
        self.assertEqual(self.sent,[r.INFO])

    def test_d2_failure(self):
        def fail(cmd):
            if cmd==self.packets[60]:
                return bytes.fromhex('698A')
            return self.exchange(cmd)
        with self.assertRaises(RuntimeError):
            r.transfer(fail,self.packets,True,self.uid,lambda _:None)
        self.assertNotIn(r.REFRESH,self.sent)

    def test_refresh_not_retried(self):
        def fail(cmd):
            result = self.exchange(cmd)
            if cmd==r.REFRESH:
                raise OSError('I/O')
            return result
        with self.assertRaisesRegex(RuntimeError,'D4'):
            r.transfer(fail,self.packets,True,self.uid,lambda _:None)
        self.assertEqual(self.sent.count(r.REFRESH),1)

    def test_complete(self):
        r.transfer(self.exchange,self.packets,True,self.uid,lambda _:None)
        self.assertEqual(self.sent,[r.INFO,*self.packets,r.REFRESH]+[r.query]*28)

    def test_d4_io_recovery(self):
        def exchange(cmd):
            result = self.exchange(cmd)
            if cmd==r.REFRESH or (cmd==r.query and self.sent.count(cmd)==1):
                raise r.DeviceIOError('0x45D')
            return result
        self.assertTrue(r.transfer(exchange,self.packets,True,self.uid,lambda _:None))
        self.assertEqual(self.sent,[r.INFO,*self.packets,r.REFRESH]+[r.query]*28)

    def test_d4_io_unconfirmed(self):
        for outcome in ('idle','busy','lost','removed'):
            self.sent=[]
            waits=[]
            def exchange(cmd):
                result = self.exchange(cmd)
                if cmd==r.REFRESH or (cmd==r.query and outcome=='lost'):
                    raise r.DeviceIOError('0x45D')
                if cmd==r.query:
                    if outcome=='removed':
                        raise RuntimeError('removed')
                    return bytes([int(outcome=='busy')])+r.OK
                return result
            with self.assertRaises(RuntimeError):
                r.transfer(exchange,self.packets,True,self.uid,waits.append)
            self.assertEqual(self.sent.count(r.REFRESH),1)
            self.assertGreaterEqual(waits.count(1),35)

    def test_d2_io_stop(self):
        def exchange(cmd):
            if cmd==self.packets[5]:
                raise r.DeviceIOError('0x45D')
            return self.exchange(cmd)
        with self.assertRaises(r.DeviceIOError):
            r.transfer(exchange,self.packets,True,self.uid,lambda _:None)
        self.assertEqual(self.sent,[r.INFO,*self.packets[:5]])

    def test_retry_candidate(self):
        def exchange(cmd):
            result=self.exchange(cmd)
            if cmd==r.REFRESH:
                raise r.DeviceIOError('0x45D')
            return bytes([1])+r.OK if cmd==r.query else result
        waits=[]
        with self.assertRaises(r.RetryCandidate) as exc:
            r.transfer(exchange,self.packets,True,self.uid,waits.append)
        self.assertEqual(exc.exception.uid,self.uid)
        self.assertEqual(waits[116],0.5)
        self.assertEqual(self.sent.count(r.query),29)
        self.assertNotIn(r.RETRY_D4,self.sent)

    def test_retry_only(self):
        r.transfer(self.exchange,[],True,self.uid,lambda _:None,retry_uid=self.uid)
        self.assertEqual(self.sent[:3],[r.INFO,r.query,bytes.fromhex('F0 D4 85 00 00')])
        self.assertTrue(all(c==r.query for c in self.sent[3:]))

    def test_wrong_retry_uid(self):
        with self.assertRaises(RuntimeError):
            r.transfer(self.exchange,[],True,self.uid,lambda _:None,retry_uid=bytes(4))
        self.assertEqual(self.sent,[])

    def test_already_idle(self):
        def exchange(cmd):
            result=self.exchange(cmd)
            return bytes([0])+r.OK if cmd==r.query else result
        with self.assertRaises(RuntimeError):
            r.transfer(exchange,[],True,self.uid,lambda _:None,retry_uid=self.uid)
        self.assertNotIn(r.RETRY_D4,self.sent)

    def test_no_second_retry(self):
        def exchange(cmd):
            result=self.exchange(cmd)
            if cmd==r.RETRY_D4:
                raise r.DeviceIOError('0x45D')
            return bytes([1])+r.OK if cmd==r.query else result
        with self.assertRaises(RuntimeError) as err:
            r.transfer(exchange,[],True,self.uid,lambda _:None,retry_uid=self.uid)
        self.assertNotIsInstance(err.exception,r.RetryCandidate)
        self.assertEqual(self.sent.count(r.RETRY_D4),1)
