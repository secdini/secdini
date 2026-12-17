import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import test, { describe } from 'node:test';
import { orderQuad, quadSize, quadToRect } from '../src/analytics/plate/detector.js';
import { extractFromZip, listZipEntries } from '../src/util/zip.js';

describe('quad geometry', () => {
  const rectangle = [
    { x: 100, y: 50 }, { x: 300, y: 50 }, { x: 300, y: 110 }, { x: 100, y: 110 },
  ];

  test('corners come back clockwise from the top-left whatever order they arrive in', () => {
    // A contour walk can start at any corner and go either way round; the warp
    // needs a known order or the plate comes out mirrored.
    for (const shuffled of [
      [rectangle[2]!, rectangle[3]!, rectangle[0]!, rectangle[1]!],
      [rectangle[3]!, rectangle[2]!, rectangle[1]!, rectangle[0]!],
      [rectangle[1]!, rectangle[0]!, rectangle[3]!, rectangle[2]!],
    ]) {
      const ordered = orderQuad(shuffled);
      assert.deepEqual(ordered[0], { x: 100, y: 50 }, 'top-left first');
      assert.deepEqual(ordered[1], { x: 300, y: 50 }, 'then top-right');
      assert.deepEqual(ordered[2], { x: 300, y: 110 }, 'then bottom-right');
      assert.deepEqual(ordered[3], { x: 100, y: 110 }, 'then bottom-left');
    }
  });

  test('ordering survives a slanted quad', () => {
    const slanted = [
      { x: 120, y: 60 }, { x: 320, y: 40 }, { x: 330, y: 100 }, { x: 130, y: 120 },
    ];
    const ordered = orderQuad([slanted[2]!, slanted[0]!, slanted[3]!, slanted[1]!]);
    assert.deepEqual(ordered[0], slanted[0]);
    assert.deepEqual(ordered[2], slanted[2]);
  });

  test('size measures the long edges, not the bounding box', () => {
    const slanted = [
      { x: 0, y: 0 }, { x: 200, y: 40 }, { x: 200, y: 100 }, { x: 0, y: 60 },
    ];
    const size = quadSize(slanted);
    // The top edge is longer than 200 because it rises as it goes.
    assert.ok(size.width > 200 && size.width < 210, `width was ${size.width}`);
    assert.ok(Math.abs(size.height - 60) < 1, `height was ${size.height}`);
  });

  test('the enclosing rectangle is padded and clamped to the frame', () => {
    const rect = quadToRect(rectangle, 960, 540, 0.1);
    assert.ok(rect.left < 100 && rect.top < 50);
    assert.ok(rect.left + rect.width > 300);

    const atEdge = quadToRect(
      [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 30 }, { x: 0, y: 30 }], 960, 540, 0.5,
    );
    assert.equal(atEdge.left, 0, 'cannot pad past the left edge');
    assert.equal(atEdge.top, 0, 'cannot pad past the top edge');
  });
});

describe('zip reading', () => {
  /** Build a minimal archive the way a wheel is laid out. */
  function buildZip(files: Array<{ name: string; body: Buffer; store?: boolean }>): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;

    for (const file of files) {
      const name = Buffer.from(file.name, 'utf8');
      const data = file.store ? file.body : deflateRawSync(file.body);
      const method = file.store ? 0 : 8;

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(file.body.length, 22);
      local.writeUInt16LE(name.length, 26);
      locals.push(local, name, data);

      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(method, 10);
      central.writeUInt32LE(data.length, 20);
      central.writeUInt32LE(file.body.length, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt32LE(offset, 42);
      centrals.push(central, name);

      offset += 30 + name.length + data.length;
    }

    const centralBuffer = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralBuffer.length, 12);
    eocd.writeUInt32LE(offset, 16);

    return Buffer.concat([...locals, centralBuffer, eocd]);
  }

  const model = Buffer.from('pretend this is four megabytes of weights'.repeat(64));

  test('entries are listed from the central directory', () => {
    const archive = buildZip([
      { name: 'pkg/__init__.py', body: Buffer.from('x = 1') },
      { name: 'pkg/models/ch_PP-OCRv4_det_infer.onnx', body: model },
    ]);
    const entries = listZipEntries(archive);
    assert.equal(entries.length, 2);
    assert.equal(entries[1]!.name, 'pkg/models/ch_PP-OCRv4_det_infer.onnx');
  });

  test('a deflated entry round-trips', () => {
    const archive = buildZip([
      { name: 'pkg/__init__.py', body: Buffer.from('x = 1') },
      { name: 'pkg/models/ch_PP-OCRv4_det_infer.onnx', body: model },
    ]);
    const extracted = extractFromZip(archive, (name) => name.endsWith('_det_infer.onnx'));
    assert.ok(extracted);
    assert.equal(extracted!.toString(), model.toString());
  });

  test('a stored entry round-trips too', () => {
    const archive = buildZip([{ name: 'raw.bin', body: model, store: true }]);
    assert.equal(extractFromZip(archive, (name) => name === 'raw.bin')!.toString(), model.toString());
  });

  test('a missing entry is reported rather than guessed at', () => {
    const archive = buildZip([{ name: 'pkg/__init__.py', body: Buffer.from('x = 1') }]);
    assert.equal(extractFromZip(archive, (name) => name.endsWith('.onnx')), null);
  });

  test('something that is not a zip is rejected', () => {
    assert.throws(() => listZipEntries(Buffer.alloc(64)), /not a zip/);
  });
});
