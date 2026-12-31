const EventEmitter = require('events')
const emitter = new EventEmitter()

emitter.emit('error', err)
emitter.emit('error', ...errors)
emitter.emit('error', new Error('whoops!'))
emitter.emit('error')
