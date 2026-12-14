// Node22 can confuse application stdout with child-v8 test event frames:
// https://github.com/nodejs/node/issues/66164
// Keep every log, assertion and per-file process isolation. Only application
// console output in test workers uses the separate stderr channel.
if (process.env.NODE_TEST_CONTEXT === 'child-v8') {
  const { Console } = require('node:console');
  global.console = new Console({ stdout: process.stderr, stderr: process.stderr });
}
