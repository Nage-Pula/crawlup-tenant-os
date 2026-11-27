import { useRef } from 'react';
import { useMotionValue, useReducedMotion, useSpring, motion } from 'framer-motion';

// A button that leans a few pixels toward the cursor. Off for touch, keyboard and reduced motion. Transform only.
export default function Magnetic({ as = 'a', className = '', children, strength = 0.25, ...rest }) {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const x = useSpring(useMotionValue(0), { stiffness: 220, damping: 18 });
  const y = useSpring(useMotionValue(0), { stiffness: 220, damping: 18 });

  function move(e) {
    if (reduce || e.pointerType !== 'mouse' || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    x.set((e.clientX - (r.left + r.width / 2)) * strength);
    y.set((e.clientY - (r.top + r.height / 2)) * strength);
  }
  function leave() { x.set(0); y.set(0); }

  if (typeof as !== 'string') {
    const Comp = as;
    return (
      <motion.span
        ref={ref}
        style={{ display: 'inline-flex', x, y }}
        onPointerMove={move}
        onPointerLeave={leave}
      >
        <Comp className={className} {...rest}>{children}</Comp>
      </motion.span>
    );
  }

  const Tag = motion[as];
  return <Tag ref={ref} className={className} style={{ x, y }} onPointerMove={move} onPointerLeave={leave} {...rest}>{children}</Tag>;
}
