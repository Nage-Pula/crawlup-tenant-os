export default function Button({ variant = '', block = false, type = 'button', className = '', children, ...rest }) {
  const cls = ['btn', variant, block ? 'block' : '', className].filter(Boolean).join(' ');
  return (
    <button type={type} className={cls} {...rest}>
      {children}
    </button>
  );
}
