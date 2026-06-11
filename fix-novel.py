import os

fp = 'D:/wlsk/zplayer/src/composables/novel-reader-engine.ts'
with open(fp, 'r', encoding='utf-8') as f:
    c = f.read()

# Find the broken section: lines 459-469
# Replace from "function getTrailingPunctuation" to the closing "}" before handlePunctuation
start_marker = "function getTrailingPunctuation(str: string): RegExpMatchArray | null {"
end_marker = "function handlePunctuation(line: string"

si = c.index(start_marker)
ei = c.index(end_marker)

# Build the new function using \uXXXX for ALL chars in the regex char class
# This is the exact same approach as eReader's getEndDot
new_func = """function getTrailingPunctuation(str: string): RegExpMatchArray | null {
  // Matches trailing/ending punctuation - same set as eReader getEndDot
  return str.match(
    /[\\uFF0C\\u3002\\uFF1A\\uFF1B\\uFF01\\uFF1F\\u3001\\uFF09\\u300B\\u300D\\u3011\\u002C\\u002E\\u003A\\u003B\\u0021\\u003F\\u005E\\u0029\\u003E\\u007D\\u005D\\u2026\\u007E\\u0025\\u00B7\\u2019\\u201D\\u0060\\u002D\\u2014\\u005F\\u007C\\u005C\\u002F\\uFF08\\u300A\\u300C\\u3010\\u0028\\u003C\\u007B\\u005B\\u2018\\u201C\\u0040\\u0023\\uFFE5\\u0024\\u0026]+$/gi,
  )
}

"""

c = c[:si] + new_func + c[ei:]

with open(fp, 'w', encoding='utf-8') as f:
    f.write(c)

print('Done!')
