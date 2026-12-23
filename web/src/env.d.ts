/// <reference types="vite/client" />

/** Base64 of a .wasm file, inlined by the `waxseal:wasm-b64` Vite plugin. */
declare module '*.wasm?b64' {
  const base64: string;
  export default base64;
}
