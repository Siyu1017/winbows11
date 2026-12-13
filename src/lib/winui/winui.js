import contextMenu from './contextMenu/contextMenu.ts';
import * as utils from './utils.js';
import { Terminal } from '@xterm/xterm';
import { createIcon } from '../../os/ui/icons/index.ts';

const WinUI = { contextMenu, createIcon, utils, Terminal };
export { createIcon };
export default WinUI;
