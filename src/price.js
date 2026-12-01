'use strict';

const { createLogger } = require('fancy-logger');

const log = createLogger('price');

/** Format an integer number of cents as a dollar string, e.g. 1250 -> "$12.50". */
function formatPrice(cents) {
  return '$' + cents / 100;
}

/** Sum a cart of { cents, qty } line items and format the total. */
function cartTotal(items) {
  const cents = items.reduce((sum, item) => sum + item.cents * item.qty, 0);
  log.debug('cart total in cents:', cents);
  return formatPrice(cents);
}

module.exports = { formatPrice, cartTotal };
