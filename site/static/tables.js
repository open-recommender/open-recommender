for (const table of document.querySelectorAll('.sl-markdown-content table')) {
  if (!(table instanceof HTMLTableElement)) continue
  const headers = table.tHead?.rows[0]?.cells
  if (!headers || headers.length < 3) continue
  if (headers.length === 3 && !table.querySelector('code') && !headers[0]?.style.textAlign) continue
  for (const cell of table.querySelectorAll('tbody td')) {
    if (!(cell instanceof HTMLTableCellElement)) continue
    const heading = headers.item(cell.cellIndex)
    if (!heading) continue
    cell.dataset['label'] = heading.textContent
    const value = document.createElement('div')
    value.append(...cell.childNodes)
    cell.append(value)
  }
  table.dataset['stack'] = ''
}
