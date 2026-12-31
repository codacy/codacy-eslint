process.on('uncaughtException', function (err) {
  process.exitCode = 1
  process.exit(1)
})
process.on('uncaughtException', function (err) {
  process.exitCode = 1
})
process.on('uncaughtException')
