// Shows Markdown in assistant replies as real formatting. Text is never inserted as HTML.
const TOKEN = /(`[^`\n]+`|\*\*(?=\S)[^\n]+?(?<=\S)\*\*|__(?=\S)[^\n]+?(?<=\S)__|(?<![\w*])\*(?=[^\s*])[^*\n]+?(?<=[^\s*])\*(?![\w*]))/;

function inline(text) {
  return text.split(TOKEN).map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part.replace(/^\*\*|\*\*$/g, ''));
    const mark = part.startsWith('`') ? 1 : part.startsWith('**') || part.startsWith('__') ? 2 : -1;
    const node = document.createElement(mark === 1 ? 'code' : mark === 2 ? 'strong' : 'em');
    const inner = part.slice(Math.abs(mark), -Math.abs(mark));
    if (mark === 1) node.textContent = inner;
    else node.append(...inline(inner));
    return node;
  });
}

function format(text) {
  const out = document.createElement('span');
  text.split('\n').forEach((line, i) => {
    if (i) out.append('\n');
    const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (heading) {
      const strong = document.createElement('strong');
      strong.append(...inline(heading[1].replace(/\*\*/g, '')));
      out.append(strong);
    } else out.append(...inline(line.replace(/^(\s*)[*-]\s+/, '$1• ')));
  });
  return out;
}

const thread = document.getElementById('thread');
new MutationObserver(() => {
  for (const turn of thread.querySelectorAll('.turn:not(.user)'))
    for (const node of [...turn.childNodes])
      if (node.nodeType === Node.TEXT_NODE && node.textContent) node.replaceWith(format(node.textContent));
}).observe(thread, { childList: true, subtree: true });
