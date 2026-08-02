const fs = require('fs')
const s = fs.readFileSync('node_modules/hls.js/dist/hls.min.js', 'utf8')
// 找 PlaylistLoader 如何创建内部 loader
let idx = s.indexOf('PlaylistLoader=')
if (idx < 0) idx = s.indexOf('class PlaylistLoader')
console.log('PlaylistLoader idx:', idx)
if (idx >= 0) console.log(s.slice(idx, idx + 2000))
