/** The part we use of the package that the types of `@hpcc-js/wasm/graphviz` refer to and do not install. */
declare module '@hpcc-js/wasm-graphviz' {
  /** The Graphviz engine, compiled to WebAssembly. */
  export class Graphviz {
    /** Loads the engine, once per page. */
    static load(): Promise<Graphviz>;
    /** Draws a DOT source as SVG. */
    dot(source: string): string;
  }
}
