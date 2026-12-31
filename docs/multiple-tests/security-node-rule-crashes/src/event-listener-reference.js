const EventEmitter = require('events')
const emitter = new EventEmitter()

emitter.on('error', onError)
emitter.on('error', function (err) {
})
emitter.on('error')
