import { createOkkakeApp } from './app.ts';
import { collectAppDom } from './dom.ts';

const dom = collectAppDom(document);
const app = createOkkakeApp(dom, undefined, APP_VERSION);
app.init();
