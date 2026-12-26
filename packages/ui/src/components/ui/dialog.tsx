"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { XIcon } from "lucide-react";

import { cn } from "@workspace/ui/lib/utils";

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      forceMount
      data-slot="dialog-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-scrim duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]",
        className,
      )}
      {...props}
    />
  );
}

type DialogVariant = "fullscreen" | "center" | "top" | "bottom" | "spotlight";

type DialogContentProps = React.ComponentProps<
  typeof DialogPrimitive.Content
> & {
  variant?: DialogVariant;
  showClose?: boolean;
  showOverlay?: boolean;
};

function DialogContent({
  className,
  children,
  variant = "center",
  showClose = true,
  showOverlay = true,
  ...props
}: DialogContentProps) {
  const positionClasses =
    variant === "center"
      ? "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
      : variant === "spotlight"
        ? "left-1/2 top-[10%] -translate-x-1/2"
        : variant === "top"
          ? "left-1/2 top-[calc(env(safe-area-inset-top)+1rem)] -translate-x-1/2"
          : "left-1/2 bottom-[calc(env(safe-area-inset-bottom)+1rem)] -translate-x-1/2";

  const sizeDefaults =
    variant === "center"
      ? "w-[520px] max-w-[calc(100dvw-1rem)] sm:max-w-[calc(100dvw-2rem)] max-h-[calc(100dvh-1rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] sm:max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"
      : variant === "spotlight"
        ? "w-[560px] max-w-[calc(100dvw-2rem)] max-h-[calc(100dvh-1rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"
        : variant === "top"
          ? "w-[720px] max-w-[min(calc(100dvw-1rem),840px)]"
          : "w-[720px] max-w-[min(calc(100dvw-1rem),840px)]";

  const animationClasses =
    variant === "top"
      ? "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:slide-out-to-top-2 data-[state=open]:slide-in-from-top-2"
      : variant === "bottom"
        ? "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:slide-out-to-bottom-2 data-[state=open]:slide-in-from-bottom-2"
        : variant === "spotlight"
          ? "dialog-spotlight-animation"
          : "dialog-center-animation";

  const radius =
    variant === "spotlight"
      ? "rounded-lg"
      : variant === "center"
        ? "rounded-xl"
        : "rounded-lg md:rounded-xl";

  return (
    <DialogPortal>
      {showOverlay ? <DialogOverlay /> : null}
      <DialogPrimitive.Content
        forceMount
        data-slot="dialog-content"
        data-variant={variant}
        className={cn(
          // repo-rules-allow wcag-visible-focus: the surface only takes focus as a fallback when a view swaps; its controls carry the focus style.
          "bg-background fixed z-50 overflow-x-hidden overflow-y-auto overscroll-contain border shadow-lg outline-none duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]",
          variant === "fullscreen"
            ? "inset-0 h-dvh w-full overflow-hidden border-0 shadow-none"
            : [radius, sizeDefaults, positionClasses, animationClasses],
          className,
        )}
        {...props}
      >
        {children}
        {showClose && (
          <DialogPrimitive.Close className="group focus-visible:border-ring focus-visible:ring-ring hover:bg-hover/50 absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] flex size-7 items-center justify-center rounded transition-[color,background-color,border-color,box-shadow] duration-200 ease-out outline-none focus-visible:ring-[3px] disabled:pointer-events-none">
            <XIcon
              size={16}
              className="opacity-60 transition-opacity group-hover:opacity-100"
            />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex flex-col gap-1 px-5 pt-5 pb-3 text-center sm:text-left",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "border-border/50 flex flex-col-reverse gap-2 border-t px-5 py-4 sm:flex-row sm:justify-end [&>button]:w-full sm:[&>button]:w-auto",
        className,
      )}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-tight font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

/** Keep the heading and details in one padded scroll region, with the actions in reach; details that bring their own actions pass none. */
function ConfirmationDialogContent({
  title,
  description,
  details,
  onOpenAutoFocus,
  onCloseAutoFocus,
  children,
}: {
  title: React.ReactNode;
  description: React.ReactNode;
  details?: React.ReactNode;
  /** Set it to start in a field; `autoFocus` is lost when the dialog opens over another one. */
  onOpenAutoFocus?: DialogContentProps["onOpenAutoFocus"];
  /** Return focus here when the dialog has no `DialogTrigger`; Radix would drop it. */
  onCloseAutoFocus?: DialogContentProps["onCloseAutoFocus"];
  children?: React.ReactNode;
}) {
  return (
    <DialogContent
      showClose={false}
      onOpenAutoFocus={onOpenAutoFocus}
      onCloseAutoFocus={onCloseAutoFocus}
      className={cn(
        "flex w-[28rem] flex-col rounded-2xl border-border/50 bg-popover",
        "max-sm:top-auto max-sm:bottom-0 max-sm:w-full max-sm:max-w-none max-sm:translate-y-0 max-sm:rounded-t-[30px] max-sm:rounded-b-none",
      )}
    >
      <div
        data-slot="dialog-body"
        role="region"
        aria-label="Confirmation details"
        tabIndex={0}
        className={cn(
          "min-h-0 space-y-4 overflow-y-auto overscroll-contain p-5 text-sm wrap-anywhere focus-visible:-outline-offset-4",
          !children && "max-sm:pb-[calc(1.25rem+env(safe-area-inset-bottom))]",
        )}
      >
        <DialogHeader className="gap-2 p-0 text-left">
          <DialogTitle className="text-balance">{title}</DialogTitle>
          <DialogDescription className="text-pretty">
            {description}
          </DialogDescription>
        </DialogHeader>
        {details}
      </div>
      {children ? (
        <DialogFooter
          className={cn(
            "shrink-0 sm:flex-wrap max-sm:pb-[calc(1rem+env(safe-area-inset-bottom))]",
            "[&>button]:h-auto [&>button]:min-h-11 [&>button]:whitespace-normal sm:pointer-fine:[&>button]:min-h-9",
          )}
        >
          {children}
        </DialogFooter>
      ) : null}
    </DialogContent>
  );
}

export {
  ConfirmationDialogContent,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
