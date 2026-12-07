"use client";

import {
  Button,
  FilledVariant,
  IconButton,
  Size,
  Type,
  type ButtonProps,
  type IconButtonProps,
} from "@workspace/ui/solace";
import { cn } from "@workspace/ui/lib/utils";

const touchTarget = "pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const actionShape = { height: "2.375rem", borderRadius: "0.625rem" };
const iconShape = { ...actionShape, width: actionShape.height };

export function ReaderActionButton({
  className,
  tone = Type.SECONDARY,
  ...props
}: Omit<ButtonProps, "size" | "style" | "type"> & { tone?: Type }) {
  return (
    <Button
      {...props}
      size={Size.MEDIUM}
      type={tone}
      style={actionShape}
      className={cn(touchTarget, "shrink-0 gap-2 border-transparent px-4 shadow-none", className)}
    />
  );
}

export function ReaderActionIcon({
  className,
  tone = Type.TERTIARY,
  iconColor = "secondary",
  ...props
}: Omit<IconButtonProps, "size" | "style" | "type" | "variant"> & { tone?: Type }) {
  return (
    <IconButton
      {...props}
      iconColor={iconColor}
      className={cn(touchTarget, className)}
      size={Size.LARGE}
      type={tone}
      variant={FilledVariant.UNFILLED}
      style={iconShape}
    />
  );
}
