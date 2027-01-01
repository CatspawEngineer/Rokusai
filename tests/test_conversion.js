const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');

// Load the conversion functions without starting the browser UI or polling the reader.
const source = readFileSync(require.resolve('../web/app.js'), 'utf8');
const {autoSettings, tone, dither, modes, raw, encode, chart, ink} = new Function(
  source.slice(0, source.indexOf('const presets')) +
  source.slice(source.indexOf('function encode('), source.indexOf('let pending=')) +
  'return {autoSettings, tone, dither, modes, raw, encode, chart, ink:init.map(rgb)}'
)();

test('Atkinson spreads gray error while direct quantization keeps a flat fill', () => {
  const gray = new Uint8ClampedArray(240 * 240 * 4).fill(120);
  for (let i = 3; i < gray.length; i += 4) gray[i] = 255;
  const [atkinson] = dither(gray, raw, 0, modes[4]);
  const [direct] = dither(gray, raw, 0, modes[5]);
  assert.deepEqual([...atkinson.slice(0, 8)], [0, 0, 0, 255, 255, 255, 255, 255]);
  assert.ok(direct.every((v, i) => v === (i % 4 === 3 ? 255 : 0)));
});

test('both new modes preserve all six exact inks and produce a device frame', () => {
  const pattern = chart();
  for (const mode of [modes[4], modes[5]]) {
    const [frame, count] = dither(pattern, raw, 38, mode);
    assert.deepEqual(frame, pattern);
    assert.ok(count > 0);
    assert.equal(encode(frame).length, 28800);
  }
});

// Three skin tones, three pastels and three grays. Sample the center of each
// patch to avoid measuring diffusion across the boundary.
const patches = [[208,150,120],[246,205,180],[158,105,79],[192,216,238],[222,190,215],[188,220,185],[128,128,128],[65,65,65],[190,190,190]];
const sample = new Uint8ClampedArray(240*240*4);
patches.forEach((color,i)=>{
  for(let y=0;y<80;y++)for(let x=0;x<80;x++)
    sample.set([...color,255],4*((Math.floor(i/3)*80+y)*240+i%3*80+x));
});
function errors(mode,linear){
  const [frame]=dither(sample,ink,38,mode,linear);
  const light=v=>v<=10?v/255/12.92:((v/255+.055)/1.055)**2.4;
  const palette=ink.map(p=>p.map((v,k)=>(light(v)-light(ink[0][k]))/(light(ink[1][k])-light(ink[0][k]))));
  return patches.map((color,i)=>{
    const sum=[0,0,0];
    for(let y=8;y<72;y++)for(let x=8;x<72;x++){
      const z=4*((Math.floor(i/3)*80+y)*240+i%3*80+x);
      const id=raw.findIndex(p=>p.every((v,k)=>v===frame[z+k]));
      for(let k=0;k<3;k++)sum[k]+=palette[id][k];
    }
    return sum.reduce((e,v,k)=>e+Math.abs(v/4096-light(color[k])),0)/3;
  });
}

test('linear mixing reduces mean reflected RGB error for each group of patches', () => {
  for (const mode of [modes[1], modes[2], modes[4]]) {
    const old = errors(mode, false);
    const current = errors(mode, true);
    for (let i = 0; i < patches.length; i += 3) {
      const total = values => values.slice(i, i + 3).reduce((a,b) => a + b);
      assert.ok(total(current) < total(old), mode.name + ' patch group ' + i);
    }
  }
});

test('mixing leaves monochrome and direct quantization unchanged', () => {
  for (const mode of [modes[3], modes[5]]) {
    assert.deepEqual(dither(sample, ink, 38, mode, true), dither(sample, ink, 38, mode, false));
  }
});

test('adaptive dithering breaks up periodic patterns while preserving mid-gray', () => {
  const gray = new Uint8ClampedArray(240 * 240 * 4).fill(128);
  for (let i = 3; i < gray.length; i += 4) gray[i] = 255;
  for (const mode of modes.slice(1, 5)) {
    const [frame] = dither(gray, raw, 38, mode, false, true);
    let sum = 0, matches = 0;
    for (let i = 0; i < frame.length; i += 4) {
      sum += frame[i];
      if (i % 960 >= 8 && frame[i] === frame[i - 8]) matches++;
    }
    assert.ok(Math.abs(sum / 57600 - 128) < 1, mode.name);
    assert.ok(Math.abs(matches / (238 * 240) - 0.5) < 0.32, mode.name);
  }
});

test('a similar-luminance color across a strong edge cannot change the other half', () => {
  const split = new Uint8ClampedArray(240 * 240 * 4);
  for (let i = 0; i < split.length; i += 4) {
    split.set(i % 960 < 480 ? [240,5,0,255] : [0,76,0,255], i);
  }
  const convert = src => dither(src, ink, 38, modes[1], true, true)[0];
  const actual = convert(split);
  const isolated = split.slice();
  for (let i = 0; i < isolated.length; i += 4) {
    if (i % 960 < 480) isolated.set([255,255,255,255], i);
  }
  const expected = convert(isolated);
  for (let y = 0; y < 240; y++) {
    const start = 960 * y + 480;
    assert.deepEqual(actual.subarray(start, start + 480), expected.subarray(start, start + 480));
  }
});

test('adaptive conversion is repeatable and leaves direct quantization unchanged', () => {
  const convert = (mode, on) => dither(sample, ink, 38, mode, true, on)[0];
  const frame = convert(modes[2], true);
  assert.deepEqual(frame, convert(modes[2], true));
  assert.equal(encode(frame).length, 28800);
  assert.deepEqual(convert(modes[5], true), convert(modes[5], false));
});

function grayRamp(start) {
  const pixels = new Uint8ClampedArray(240 * 240 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const v = start + (i / 4) % 80;
    pixels.set([v,v,v,255], i);
  }
  return pixels;
}

test('automatic correction lifts a dark crop and avoids lifting bright highlights', () => {
  const dark = grayRamp(10);
  const settings = autoSettings(dark);
  const result = tone(dark, [0,0,0,...settings]);
  assert.ok(result[160] > dark[160]);
  assert.equal(result[160], result[161]);
  assert.equal(settings[3], 100);
  assert.equal(autoSettings(grayRamp(165))[1], 0);
  assert.deepEqual(autoSettings(dark), settings);
});

test('automatic correction ignores white margins and leaves flat fills alone', () => {
  const crop = grayRamp(20);
  const padded = crop.slice();
  padded.fill(255, padded.length / 4);
  assert.deepEqual(autoSettings(padded), autoSettings(crop));
  for (const v of [0, 100, 255]) {
    const flat = new Uint8ClampedArray([v,v,v,255]);
    assert.deepEqual(autoSettings(flat), [0,0,0,100,0]);
  }
});

test('automatic correction respects slider ranges and avoids oversaturating vivid colors', () => {
  const vivid = new Uint8ClampedArray([255,0,0,255,0,255,0,255]);
  assert.equal(autoSettings(vivid)[3], 100);
  for (const crop of [sample, vivid, grayRamp(0), grayRamp(175)]) {
    autoSettings(crop).forEach((value,i) => {
      assert.ok(Number.isInteger(value) && value >= 0 && value <= [45,100,100,200,100][i]);
    });
  }
});
