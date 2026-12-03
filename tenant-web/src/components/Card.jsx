export default function Card({ title, action, children, className = '', as: Tag = 'section' }) {
  return (
    <Tag className={`card ${className}`.trim()}>
      {(title || action) && (
        <div className="card-head">
          {title ? <h2>{title}</h2> : <span />}
          {action}
        </div>
      )}
      {children}
    </Tag>
  );
}
