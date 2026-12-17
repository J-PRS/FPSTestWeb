const U32 = 4_294_967_296;
const U32_HALF = 2_147_483_648;

/** Re-expand the u32 low bits of an epoch-ms paint stamp against receive
 *  time. Chooses the nearest modular epoch, so residual clock error may
 *  put an honest stamp slightly in the future without wrapping it ~49
 *  days into the past. Valid because evidence windows are seconds, not days. */
export function expandPaintStamp(lowBits: number, receiveAt: number): number {
  const low = receiveAt % U32;
  const wrapped = (((lowBits - low + U32_HALF) % U32) + U32) % U32;
  return receiveAt + wrapped - U32_HALF;
}
