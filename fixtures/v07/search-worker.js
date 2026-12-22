import { parentPort, workerData } from 'node:worker_threads';
import { searchFiles } from './search.js';

parentPort.postMessage(await searchFiles(workerData));
