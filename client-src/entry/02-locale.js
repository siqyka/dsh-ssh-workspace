export {
  localeModule,
}

// =========================================================================
// Locale, loaded in apply
// =========================================================================
const localeModule = () => require.async('./client.locale.js')
