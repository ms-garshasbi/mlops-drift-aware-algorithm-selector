'use strict';
const path = require('path');
const { fork } = require('child_process');

class Runner {
  call(message) {
    if (this.pending) throw new Error('The worker is still busy');
    if (!this.child) {
      const child = this.child = fork(path.join(__dirname, 'worker.js'));
      child.on('message', answer => this.finish(answer));
      child.on('exit', () => { if (this.child === child) { this.child = null; this.finish({ skipped: 'worker stopped' }); } });
    }
    return new Promise(resolve => { this.pending = resolve; this.child.send(message); });
  }
  finish(answer) { const resolve = this.pending; this.pending = null; resolve?.(answer); }
  stop() { this.child?.kill(); }
}

module.exports = { Runner };
