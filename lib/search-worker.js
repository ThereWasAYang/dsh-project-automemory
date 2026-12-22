import { parentPort, workerData } from 'node:worker_threads';
import { scanLines } from './search.js';

parentPort.postMessage(await scanLines(workerData));
