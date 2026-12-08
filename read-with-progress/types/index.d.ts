export type ReadingDoc = { path: string; name: string; text: string }

declare module 'claude-code' {
  interface PluginState {
    'read-with-progress': {
      doc: Shaped<ReadingDoc | null>
      offset: Shaped<number>
      tocOpen: Shaped<boolean>
      isOpen: Shaped<boolean>
      tocOffset: Shaped<number>
      isShown: Shaped<boolean>
    }
  }
}
