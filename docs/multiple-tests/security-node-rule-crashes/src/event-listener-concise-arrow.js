const EventEmitter = require('events')
const emitter = new EventEmitter()

emitter.on('error', err => console.error(err))
emitter.on('error', function (err) {
  console.log(err)
})
