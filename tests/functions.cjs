const ts = require('typescript')

module.exports = (source, names) => {
  const file = ts.createSourceFile('fixture.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  return names.map(name => {
    const declaration = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
    if (!declaration) throw new Error(`Missing function: ${name}`)
    return declaration.getText(file)
  }).join('\n')
}
