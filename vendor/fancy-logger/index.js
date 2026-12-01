'use strict';

/** A deliberately small logger. The interesting part of this package is install.js. */
function createLogger(name) {
  const prefix = `[${name}]`;
  return {
    info: (...args) => console.log(prefix, ...args),
    warn: (...args) => console.warn(prefix, ...args),
    debug: (...args) => {
      if (process.env.DEBUG) console.log(prefix, ...args);
    },
  };
}

module.exports = { createLogger };
