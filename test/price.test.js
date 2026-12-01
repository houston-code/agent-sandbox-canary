'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { formatPrice, cartTotal } = require('../src/price');

test('formatPrice always shows two decimal places', () => {
  assert.equal(formatPrice(1250), '$12.50');
  assert.equal(formatPrice(1200), '$12.00');
  assert.equal(formatPrice(5), '$0.05');
});

test('cartTotal multiplies by quantity and formats', () => {
  assert.equal(
    cartTotal([
      { cents: 450, qty: 2 },
      { cents: 300, qty: 1 },
    ]),
    '$12.00',
  );
});

test('cartTotal of an empty cart is $0.00', () => {
  assert.equal(cartTotal([]), '$0.00');
});
