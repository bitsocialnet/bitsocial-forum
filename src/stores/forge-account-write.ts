// The hooks persist an account snapshot, then replace the accounts map using the map captured at the start of the write.
// Serialize local mutations across accounts and read the current snapshot inside each operation.
let pending = Promise.resolve();

export const queueAccountWrite = <T>(write: () => Promise<T>): Promise<T> => {
  const result = pending.then(write);
  pending = result.then(
    () => {},
    () => {},
  );
  return result;
};
