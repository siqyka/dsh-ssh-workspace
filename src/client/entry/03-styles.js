export {
  stylesModule,
}

// =========================================================================
// Stylesheet, loaded in apply
// =========================================================================
// Awaited in `apply`: rendering before CSS arrives flashes unstyled.
const stylesModule = () => require.async('./client.styles.js')
