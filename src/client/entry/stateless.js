export {
  chunksModule,
  kernelModule,
}

// =========================================================================
// The stateless bottom layer, loaded in apply
// =========================================================================
//
// The seam is one-way: `client.kernel.js` borrows nothing from this file,
// while this file's stubs are filled by `loadBootChunks()` before `apply`
// registers any slot. The manifest fetches first because its data decides
// the load order of every other boot chunk.
const chunksModule = () => require.async('./client.chunks.js')
const kernelModule = () => require.async('./client.kernel.js')
