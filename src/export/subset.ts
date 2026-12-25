// Font subsetting with HarfBuzz (wasm, from the harfbuzzjs package). A full
// Traditional Chinese font is 7 MB; an exported paper needs a few hundred
// glyphs of it. pdf-lib's own subsetter is not reliable with large CJK fonts,
// so the export embeds a subset made here.

interface HbExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  malloc(n: number): number;
  free(p: number): void;
  hb_blob_create(data: number, len: number, mode: number, user: number, destroy: number): number;
  hb_blob_destroy(blob: number): void;
  hb_blob_get_data(blob: number, len: number): number;
  hb_blob_get_length(blob: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_destroy(face: number): void;
  hb_face_reference_blob(face: number): number;
  hb_set_add(set: number, v: number): void;
  hb_set_clear(set: number): void;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_destroy(input: number): void;
  hb_subset_input_unicode_set(input: number): number;
  hb_subset_input_set(input: number, which: number): number;
  hb_subset_input_set_flags(input: number, flags: number): void;
  hb_subset_or_fail(face: number, input: number): number;
}

export interface Subsetter {
  /** A new font file holding only the glyphs for these code points. */
  subset(font: Uint8Array, codePoints: Iterable<number>): Uint8Array;
}

const HB_MEMORY_MODE_WRITABLE = 2;
const HB_SUBSET_FLAGS_NO_HINTING = 1;
const HB_SUBSET_SETS_LAYOUT_FEATURE_TAG = 6;

export async function createSubsetter(wasm: BufferSource): Promise<Subsetter> {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const hb = instance.exports as unknown as HbExports;
  hb._initialize?.();
  return {
    subset(font, codePoints) {
      const ptr = hb.malloc(font.byteLength);
      new Uint8Array(hb.memory.buffer).set(font, ptr);
      const blob = hb.hb_blob_create(ptr, font.byteLength, HB_MEMORY_MODE_WRITABLE, 0, 0);
      const face = hb.hb_face_create(blob, 0);
      hb.hb_blob_destroy(blob);
      const input = hb.hb_subset_input_create_or_fail();
      if (!input) {
        hb.hb_face_destroy(face);
        hb.free(ptr);
        throw new Error("字型子集化失敗（無法建立輸入）");
      }
      const set = hb.hb_subset_input_unicode_set(input);
      hb.hb_set_add(set, 0x20);
      for (const cp of codePoints) hb.hb_set_add(set, cp);
      // No substitutions or kerning tables: one character, one glyph, the width the layout measured.
      hb.hb_set_clear(hb.hb_subset_input_set(input, HB_SUBSET_SETS_LAYOUT_FEATURE_TAG));
      hb.hb_subset_input_set_flags(input, HB_SUBSET_FLAGS_NO_HINTING);
      const sub = hb.hb_subset_or_fail(face, input);
      hb.hb_subset_input_destroy(input);
      if (!sub) {
        hb.hb_face_destroy(face);
        hb.free(ptr);
        throw new Error("字型子集化失敗");
      }
      const result = hb.hb_face_reference_blob(sub);
      const data = hb.hb_blob_get_data(result, 0);
      const len = hb.hb_blob_get_length(result);
      const out = new Uint8Array(hb.memory.buffer).slice(data, data + len);
      hb.hb_blob_destroy(result);
      hb.hb_face_destroy(sub);
      hb.hb_face_destroy(face);
      hb.free(ptr);
      if (!len) throw new Error("字型子集化失敗（結果是空的）");
      return out;
    },
  };
}
