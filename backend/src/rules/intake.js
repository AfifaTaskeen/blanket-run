import { beginChange, refuse, stockKey, isId, isItemType, isValidQty, QTY_MESSAGE, ITEM_TYPES } from './model.js';

// Coordinator logs donated items arriving at a collection point.
// command: { type: 'INTAKE', pointId, itemType, qty }
export function intake(state, command) {
  const { pointId, itemType, qty } = command;

  if (!isId(pointId)) return refuse(400, 'BAD_INPUT', 'A collection point is required.');
  if (!isItemType(itemType)) return refuse(400, 'BAD_INPUT', `Item type must be one of: ${ITEM_TYPES.join(', ')}.`);
  if (!isValidQty(qty)) return refuse(400, 'BAD_INPUT', QTY_MESSAGE);
  if (!state.meta.points[pointId]) return refuse(404, 'NOT_FOUND', `Unknown collection point "${pointId}".`);

  const change = beginChange(state);
  const key = stockKey(pointId, itemType);

  if (change.draft.stock[key]) {
    const stock = change.draft.stock[key];
    stock.received += qty;
    stock.available += qty;
    change.touch('stock', key);
  } else {
    change.create('stock', key, { pointId, itemType, received: qty, available: qty, reserved: 0, carried: 0, delivered: 0 });
  }
  return change.done();
}
