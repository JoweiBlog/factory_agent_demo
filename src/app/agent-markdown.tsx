'use client';

import { createContext, memo, useContext } from 'react';
import { Streamdown, type Components } from 'streamdown';

const OpenOrder = createContext<(id: string) => void>(() => undefined);
const orderIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function OrderReference(props: Record<string, unknown>) {
  const openOrder = useContext(OpenOrder);
  const orderId = props['order-id'];
  if (typeof orderId !== 'string' || !orderIdPattern.test(orderId)) return null;
  const label = typeof props.label === 'string' ? props.label.trim().slice(0, 60) : '';
  return <button type="button" className="order-reference" onClick={() => openOrder(orderId)}>
    <span>{label || '查看订单'}</span><span aria-hidden="true">↗</span>
  </button>;
}

const messageComponents: Components = {
  'order-ref': OrderReference,
};

const allowedTags = { 'order-ref': ['order-id', 'label'] };
const allowedElements = [
  'a', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'li', 'ol', 'p', 'pre', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
  ...Object.keys(allowedTags),
];

export const AgentMarkdown = memo(function AgentMarkdown({ text, streaming = false, onOpenOrder }: {
  text: string;
  streaming?: boolean;
  onOpenOrder: (id: string) => void;
}) {
  return <OpenOrder.Provider value={onOpenOrder}>
    <Streamdown
      className="agent-markdown"
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming}
      components={messageComponents}
      allowedElements={allowedElements}
      allowedTags={allowedTags}
      controls={false}
      urlTransform={(url) => /^https?:\/\//i.test(url) ? url : undefined}
    >
      {text}
    </Streamdown>
  </OpenOrder.Provider>;
});
