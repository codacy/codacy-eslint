const EventEmitter = require('events')
const emitter = new EventEmitter()

emitter.on('error', function (err) {
  failed = true
  console.error(err)
})
emitter.on('error', function (err) {
  failed = true
})
