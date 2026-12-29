export const textMateBundle = {
  name: "Syntax sample.tmbundle",
  grammars: [
    {
      name: "ML.plist",
      source: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple Computer//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>scopeName</key><string>source.grove-ml</string>
<key>fileTypes</key><array><string>ml</string><string>scm.example</string></array>
<key>patterns</key><array>
  <dict><key>include</key><string>source.grove-ml-comment</string></dict>
  <dict><key>name</key><string>keyword.control</string><key>match</key><string>\\blet\\b</string></dict>
  <dict><key>name</key><string>string.quoted.double</string><key>begin</key><string>"</string><key>end</key><string>"</string></dict>
  <dict><key>name</key><string>constant.numeric</string><key>match</key><string>\\b[0-9]+\\b</string></dict>
</array></dict></plist>`,
    },
    {
      name: "Comments.tmLanguage.json",
      source: JSON.stringify({
        scopeName: "source.grove-ml-comment",
        patterns: [{ name: "comment.block", begin: "\\(\\*", end: "\\*\\)" }],
      }),
    },
    {
      name: "Lexer.tmLanguage",
      source: JSON.stringify({
        scopeName: "source.grove-lexer",
        fileTypes: ["mll"],
        patterns: [{ include: "source.grove-ml" }],
      }),
    },
  ],
};
export const textMateSample =
  'let value = "😀"\n(* comment\ncontinued *) let n = 42\n';
