// Error classification shared by the engine client and the UI.

/**
 * Out-of-memory in its many spellings: canvas and ImageData allocation in Chromium
 * ("Out of memory at ImageData creation", "Array buffer allocation failed"), WASM heap
 * growth ("WebAssembly.Memory.grow(): Maximum memory size exceeded"), a Rust allocation
 * failure (aborts as an `unreachable` trap), Firefox (NS_ERROR_OUT_OF_MEMORY) and
 * Safari ("Out of memory").
 */
const MEMORY_ERROR = /out of memory|allocation failed|could not allocate|cannot allocate|maximum memory|memory\.grow|unreachable|NS_ERROR_OUT_OF_MEMORY/i;

export function isMemoryError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return MEMORY_ERROR.test(msg);
}
