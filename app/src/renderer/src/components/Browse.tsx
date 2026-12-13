import { Icon } from './icons'

export function SearchBox({ value, set, label, id }: { value: string; set: (value: string) => void; label: string; id?: string }) {
  return (
    <div className="search-box">
      <Icon name="search" size={16} />
      <input
        type="text" aria-label={label} value={value} placeholder={label} id={id}
        spellCheck={false} onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) { e.stopPropagation(); set('') }
        }}
      />
      {value && <button className="icon-btn" aria-label="Clear search" onClick={() => set('')}><Icon name="x" size={14} /></button>}
    </div>
  )
}

export function EmptySearch({ clear }: { clear: () => void }) {
  return (
    <div className="empty-search">
      <Icon name="search" size={24} />
      <h2>No results</h2>
      <button className="link" onClick={clear}>Clear search</button>
    </div>
  )
}
