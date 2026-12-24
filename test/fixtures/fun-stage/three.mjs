// The stage and the worlds import the library by its name, `three`. A page answers with an import map; in Node this does, for files imported after it.
import { registerHooks } from 'node:module';

const url = new URL('../../../components/fun-worlds/three/build/three.module.js', import.meta.url).href;
registerHooks({ resolve: (name, context, next) => (name === 'three' ? { url, format: 'module', shortCircuit: true } : next(name, context)) });
