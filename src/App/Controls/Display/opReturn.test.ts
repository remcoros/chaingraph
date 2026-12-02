import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils.js';
import { decodeOpReturn } from './opReturn';
import { OpReturnData } from './OpReturnData';

const utf8 = (value: string) => bytesToHex(new TextEncoder().encode(value));
function push(hex: string): string {
  const length = hex.length / 2;
  if (length < 76) return length.toString(16).padStart(2, '0') + hex;
  if (length < 256) return `4c${length.toString(16).padStart(2, '0')}${hex}`;
  return `4d${(length & 255).toString(16).padStart(2, '0')}${(length >> 8).toString(16).padStart(2, '0')}${hex}`;
}

describe('OP_RETURN display decoding', () => {
  it('only classifies a leading OP_RETURN opcode, including empty data', () => {
    expect(decodeOpReturn()).toBeUndefined();
    expect(decodeOpReturn('')).toBeUndefined();
    expect(decodeOpReturn('006a')).toBeUndefined();
    expect(decodeOpReturn('016a')).toBeUndefined();
    expect(decodeOpReturn('6A')).toMatchObject({
      preview: 'OP_RETURN',
      format: 'empty',
      byteLength: 0,
    });
    expect(decodeOpReturn('6a00')).toMatchObject({ format: 'empty', pushes: 1 });
  });

  it('reads literal pushes and keeps multiple data boundaries visible', () => {
    expect(decodeOpReturn(`6a${push(utf8('Hello'))}${push(utf8('Bitcoin ₿'))}`)).toMatchObject({
      preview: 'OP_RETURN Hello | Bitcoin ₿',
      display: 'Hello | Bitcoin ₿',
      hex: `${utf8('Hello')} ${utf8('Bitcoin ₿')}`,
      format: 'text',
      pushes: 2,
    });
  });

  it('supports all push length forms without assuming minimal encoding', () => {
    for (const length of ['01', '4c01', '4d0100', '4e01000000']) {
      expect(decodeOpReturn(`6a${length}41`)).toMatchObject({
        display: 'A',
        hex: '41',
        byteLength: 1,
      });
      expect(decodeOpReturn(`6a${length}01`)).toMatchObject({
        display: '0x01',
        hex: '01',
        format: 'hex',
      });
    }
  });

  it('decodes a PUSHDATA4 payload longer than one byte can describe', () => {
    const text = 'A'.repeat(256);
    const hex = utf8(text);
    expect(decodeOpReturn(`6a4e00010000${hex}`)).toMatchObject({
      display: text,
      byteLength: 256,
    });
  });

  it.each(['01010000', '01000100', '01000001'])(
    'rejects a truncated PUSHDATA4 push when a high byte is present: %s',
    (length) => {
      const tail = `4e${length}41`;
      expect(decodeOpReturn(`6a${tail}`)).toMatchObject({
        format: 'hex',
        hex: tail,
        warning: expect.stringContaining('Truncated'),
      });
    },
  );

  it.each(['6a4c', '6a4d01', '6a4e010000', '6a0341', '6a4effffffff'])(
    'keeps malformed push bytes as hex: %s',
    (hex) => {
      expect(decodeOpReturn(hex)).toMatchObject({
        format: 'hex',
        hex: hex.slice(2),
        warning: expect.stringContaining('Truncated'),
      });
    },
  );

  it('does not decode a partial message before an opcode or malformed tail', () => {
    expect(decodeOpReturn('6a014161')).toMatchObject({
      format: 'hex',
      display: '0x014161',
      warning: expect.stringContaining('additional opcodes'),
    });
    expect(decodeOpReturn('6a01414c')).toMatchObject({
      format: 'hex',
      display: '0x01414c',
      warning: expect.stringContaining('Truncated'),
    });
    // OP_1 is an opcode, not a literal byte push. Do not turn it into text data.
    expect(decodeOpReturn('6a51')?.display).toBe('0x51');
  });

  it.each(['ff', 'c080', 'eda080', '00', '417f42', 'c285'])(
    'uses hex for invalid UTF-8 or binary controls: %s',
    (hex) => {
      expect(decodeOpReturn(`6a${push(hex)}`)).toMatchObject({
        display: `0x${hex}`,
        format: 'hex',
      });
    },
  );

  it('escapes line and directional controls, including a leading BOM', () => {
    const text = '\ufeffHello\nworld\t\u202eexe\u2066\u2028';
    expect(decodeOpReturn(`6a${push(utf8(text))}`)).toMatchObject({
      display: '\\u{feff}Hello\\nworld\\t\\u{202e}exe\\u{2066}\\u{2028}',
      format: 'text',
      warning: expect.stringContaining('shown as escapes'),
      hex: utf8(text),
    });
  });

  it('renders markup-shaped payloads as text in the disclosure', () => {
    const text = '<mark>chain data</mark>';
    const hex = `6a${push(utf8(text))}`;
    expect(decodeOpReturn(hex)?.display).toBe(text);
    const html = renderToStaticMarkup(createElement(OpReturnData, { hex }));
    expect(html).toContain('&lt;mark&gt;chain data&lt;/mark&gt;');
    expect(html).not.toContain('<mark');
  });

  it('shortens by code point and retains full copyable data', () => {
    const text = '₿😀'.repeat(1000);
    const decoded = decodeOpReturn(`6a${push(utf8(text))}`)!;
    expect(decoded.preview).toBe(`OP_RETURN ${'₿😀'.repeat(36)}…`);
    expect(decoded.display).toBe(text);
    expect(decoded.byteLength).toBe(7000);
  });

  it('decodes a 64 KiB script and stops at one byte over the display limit', () => {
    const payload = '41'.repeat(65_536 - 4);
    const hex = `6a${push(payload)}`;
    expect(decodeOpReturn(hex)).toMatchObject({ format: 'text', byteLength: 65_532 });
    expect(decodeOpReturn(`${hex}00`)).toMatchObject({
      format: 'unavailable',
      hex: '',
      warning: expect.stringContaining('64 KiB'),
    });
  });

  it.each(['6a0', '6aZZ', '6a 00'])(
    'marks invalid script hex rather than decoding it: %s',
    (hex) => {
      expect(decodeOpReturn(hex)).toMatchObject({
        format: 'unavailable',
        warning: 'Script hex is malformed.',
      });
    },
  );
});
