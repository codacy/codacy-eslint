async function releaseAndReturn (lock) {
  try {
    await lock.release()
  } finally {
    lock.close()
  }
  return lock
}

async function releaseInBlock (lock) {
  if (lock) {
    try {
      await lock.release()
    } finally {
      lock.close()
    }
  }
}

async function releaseOnly (lock) {
  try {
    await lock.release()
  } finally {
    lock.close()
  }
}

async function readOnly (store) {
  const value = await store.read()
}

async function readWithCatch (store) {
  const value = 1
  try {
    await store.read()
  } catch (err) {
    store.fail(err)
  }
}
