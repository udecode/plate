'use client';

import { cn } from 'cn';
import { CornerDownLeftIcon } from 'lucide-react';
import { getEditableElement, isComposingKeyEvent } from 'platejs/dom';
import { useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import {
  type CommandArgument,
  getCommandDefaultArguments,
  validateCommandArguments,
} from './command-arguments';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from './floating-popover';

/**
 * Keyboard-first typed argument form rendered as a `<div>` (never a nested
 * `<form>`) so Enter never submits a host chat `<form>` and inputs never leak
 * into outer `FormData`.
 */
export function CommandArgumentForm({
  arguments: schema,
  className,
  description,
  inlineArg = '',
  submitLabel = 'Run',
  title,
  onCancel,
  onSubmit,
}: {
  arguments: readonly CommandArgument[];
  className?: string;
  description?: string;
  inlineArg?: string;
  submitLabel?: string;
  title: string;
  onCancel: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const [values, setValues] = React.useState<Record<string, string>>(() =>
    getCommandDefaultArguments(schema, inlineArg)
  );
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const firstFieldRef = React.useRef<
    HTMLButtonElement | HTMLInputElement | null
  >(null);
  const idPrefix = React.useId();

  React.useEffect(() => {
    firstFieldRef.current?.focus();
  }, []);

  const handleSubmit = () => {
    const result = validateCommandArguments(schema, values);

    if (!result.ok) {
      setErrors(result.errors);

      return;
    }

    setErrors({});
    onSubmit(result.values);
  };

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard shortcut container for Enter submit and Escape cancel without nesting a form.
    <div
      aria-label={title}
      className={cn('flex flex-col gap-3', className)}
      data-slot="command-argument-form"
      role="group"
      onKeyDown={(event) => {
        if (isComposingKeyEvent(event)) return;

        const NodeCtor = event.currentTarget.ownerDocument.defaultView?.Node;

        // A select's list is portaled outside the form; its keys stay with it.
        if (
          NodeCtor &&
          event.target instanceof NodeCtor &&
          !event.currentTarget.contains(event.target)
        ) {
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          event.nativeEvent.stopImmediatePropagation();
          onCancel();

          return;
        }
        if (event.key === 'Enter') {
          const HtmlElementCtor =
            event.currentTarget.ownerDocument.defaultView?.HTMLElement;

          if (
            HtmlElementCtor &&
            event.target instanceof HtmlElementCtor &&
            event.target.closest('button, a, textarea, [role="button"]')
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          handleSubmit();
        }
      }}
    >
      <div className="flex flex-col gap-0.5">
        <div className="text-sm font-medium text-foreground">{title}</div>
        {description ? (
          <div className="text-xs text-muted-foreground">{description}</div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2.5">
        {schema.map((arg, index) => {
          const fieldId = `${idPrefix}-${arg.name}`;
          const error = errors[arg.name];

          return (
            <div key={arg.name} className="flex flex-col gap-1">
              <label
                className="text-xs font-medium text-foreground"
                htmlFor={fieldId}
              >
                {arg.label}
                {arg.required ? (
                  <span aria-hidden="true" className="ms-0.5 text-destructive">
                    *
                  </span>
                ) : null}
              </label>

              {arg.type === 'select' ? (
                <Select
                  value={values[arg.name] ?? ''}
                  onValueChange={(nextValue) => {
                    if (nextValue == null) return;

                    setValues((prev) => ({ ...prev, [arg.name]: nextValue }));
                    if (error) {
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next[arg.name];

                        return next;
                      });
                    }
                  }}
                >
                  <SelectTrigger
                    id={fieldId}
                    ref={
                      index === 0
                        ? (node) => {
                            firstFieldRef.current = node;
                          }
                        : undefined
                    }
                    aria-invalid={Boolean(error) || undefined}
                    className="w-full"
                    data-arg-name={arg.name}
                    size="sm"
                  >
                    <SelectValue
                      placeholder={`Select ${arg.label.toLowerCase()}…`}
                    >
                      {arg.options.find(
                        (option) => option.value === values[arg.name]
                      )?.label ?? `Select ${arg.label.toLowerCase()}…`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {arg.options.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id={fieldId}
                  ref={
                    index === 0
                      ? (node) => {
                          firstFieldRef.current = node;
                        }
                      : undefined
                  }
                  aria-invalid={Boolean(error) || undefined}
                  className="h-8 text-sm"
                  data-arg-name={arg.name}
                  placeholder={arg.placeholder}
                  value={values[arg.name] ?? ''}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    setValues((prev) => ({ ...prev, [arg.name]: nextValue }));
                    if (error) {
                      setErrors((prev) => {
                        const next = { ...prev };
                        delete next[arg.name];

                        return next;
                      });
                    }
                  }}
                />
              )}

              {error ? (
                <p
                  className="text-xs text-destructive"
                  data-slot="command-argument-error"
                  role="alert"
                >
                  {error}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-end gap-1.5 pt-1">
        <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" type="button" onClick={handleSubmit}>
          {submitLabel}
          <CornerDownLeftIcon className="ms-1 size-3.5" />
        </Button>
      </div>
    </div>
  );
}

/**
 * Caret-anchored popover hosting `<CommandArgumentForm>` outside
 * `<InlineCombobox>` so dismissing the combobox never unmounts the form.
 */
export function CommandArgumentPopover({
  anchorRect,
  arguments: schema,
  contextElement,
  description,
  inlineArg,
  open,
  side = 'bottom',
  submitLabel,
  title,
  onCancel,
  onSubmit,
}: {
  anchorRect: DOMRect | null;
  arguments: readonly CommandArgument[];
  contextElement?: Element | null;
  description?: string;
  inlineArg?: string;
  open: boolean;
  /** Preferred vertical placement relative to the caret anchor. Defaults to `'bottom'`. */
  side?: 'bottom' | 'top';
  submitLabel?: string;
  title: string;
  onCancel: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const editor = useOptionalEditor();
  const resolvedContext =
    contextElement ?? (editor ? getEditableElement(editor) : null);
  const virtualAnchor = React.useMemo(
    () =>
      anchorRect
        ? {
            contextElement: resolvedContext ?? undefined,
            getBoundingClientRect: () => anchorRect,
          }
        : null,
    [anchorRect, resolvedContext]
  );

  if (!open || !virtualAnchor) return null;

  return (
    <FloatingPopover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel();
      }}
    >
      <FloatingPopoverAnchor element={virtualAnchor} />
      <FloatingPopoverContent
        align="start"
        className="w-72 p-3"
        data-slot="command-argument-popover"
        side={side}
        sideOffset={6}
      >
        <CommandArgumentForm
          key={`${title}:${inlineArg ?? ''}`}
          arguments={schema}
          description={description}
          inlineArg={inlineArg}
          submitLabel={submitLabel}
          title={title}
          onCancel={onCancel}
          onSubmit={onSubmit}
        />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
