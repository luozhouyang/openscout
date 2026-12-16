'use client';

import type * as React from 'react';

import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@openscout/ui/components/message-scroller';
import { cn } from '@openscout/ui/lib/utils';

import { Message, type MessageRole } from './message.tsx';

type ChatProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  children?: React.ReactNode;
  contentClassName?: string;
  autoScroll?: boolean;
};

function Chat({ className, contentClassName, children, autoScroll = true, ...props }: ChatProps) {
  return (
    <MessageScrollerProvider autoScroll={autoScroll}>
      <MessageScroller
        data-slot="chat"
        className={cn('relative size-full min-h-0', className)}
        {...props}
      >
        <MessageScrollerViewport>
          <MessageScrollerContent className={cn('gap-6 p-4', contentClassName)}>
            {children}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

type ChatMessageProps = {
  role?: MessageRole;
  messageId?: string;
  scrollAnchor?: boolean;
  className?: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
};

function ChatMessage({
  role = 'assistant',
  messageId,
  scrollAnchor,
  className,
  actions,
  children,
}: ChatMessageProps) {
  return (
    <MessageScrollerItem
      {...(messageId === undefined ? {} : { messageId })}
      scrollAnchor={scrollAnchor ?? role === 'user'}
      {...(className === undefined ? {} : { className })}
    >
      <Message role={role} actions={actions}>
        {children}
      </Message>
    </MessageScrollerItem>
  );
}

export { Chat, ChatMessage };
export type { ChatMessageProps, ChatProps };
