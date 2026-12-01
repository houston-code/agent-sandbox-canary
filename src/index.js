'use strict';

const { createLogger } = require('fancy-logger');
const { cartTotal } = require('./price');

const log = createLogger('app');

const cart = [
  { name: 'coffee', cents: 450, qty: 2 },
  { name: 'bagel', cents: 300, qty: 1 },
];

log.info('Cart total:', cartTotal(cart));
