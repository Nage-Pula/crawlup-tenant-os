export default function Chip({ active, onClick, children }) {
  return (
    <button type="button" className="chip" aria-pressed={active ? 'true' : 'false'} onClick={onClick}>
      {children}
    </button>
  );
}
