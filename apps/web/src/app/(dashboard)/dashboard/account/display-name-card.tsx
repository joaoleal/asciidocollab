"use client";

import { Pressable } from "@/components/ui/pressable";
import { useDeferredValue, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Avatar } from "@/components/avatar";
import { DICEBEAR_STYLES, DEFAULT_AVATAR_STYLE } from "@/lib/avatars";
import { authApi, ApiError } from "@/lib/api";
import { useTouchedFields } from "@/hooks/use-touched-fields";

const FIELDS = ["displayName"] as const;

const MODIFIER_KEYS = new Set(["Alt", "AltGraph", "Control", "Meta", "Shift", "CapsLock", "Fn", "OS"]);
type FieldName = (typeof FIELDS)[number];

const schema = z.object({
  displayName: z
    .string()
    .min(1, "Display name cannot be empty")
    .max(100, "Display name must be at most 100 characters"),
});

interface DisplayNameCardProperties {
  displayName: string;
  avatarKey?: string | null;
}

/** Card allowing the user to update their display name and choose an avatar style and variant. */
export function DisplayNameCard({ displayName: initialDisplayName, avatarKey: initialAvatarKey = null }: DisplayNameCardProperties) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [selectedAvatarKey, setSelectedAvatarKey] = useState<string>(initialAvatarKey ?? DEFAULT_AVATAR_STYLE);
  // The style tile under the mouse, and the one with keyboard focus, preview their animation; the others
  // stay still. Tracked apart, so the mouse passing over one tile never stops the focused one.
  const [hoveredStyle, setHoveredStyle] = useState<string | null>(null);
  const [focusedStyle, setFocusedStyle] = useState<string | null>(null);
  // Focus previews only when the keyboard moved it. A click or tap focuses the tile too (a tap's focus
  // arrives after the finger has lifted), and that preview would outlast the pointer, so the latest
  // input decides: a key press since the last pointer press means the keyboard is in use.
  const keyboardInUseReference = useRef(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A bare modifier or a shortcut (Alt+Tab to another window, Ctrl+C) is not keyboard navigation.
      if (event.altKey || event.ctrlKey || event.metaKey || MODIFIER_KEYS.has(event.key)) return;
      keyboardInUseReference.current = true;
    };
    const onPointerDown = () => {
      keyboardInUseReference.current = false;
      // A click on the tile that already has focus fires no focus event, so its preview ends here.
      setFocusedStyle(null);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const successTimerReference = useRef<ReturnType<typeof setTimeout>>(null);
  const { touch, isTouched } = useTouchedFields(FIELDS);
  // The 46 previews (the variant grid and the hovered or focused style tiles animated) redraw at a lower priority than the keystroke that renamed them.
  const previewName = useDeferredValue(displayName || initialDisplayName);

  const colonIndex = selectedAvatarKey.indexOf(':');
  const selectedStyle = colonIndex === -1 ? selectedAvatarKey : selectedAvatarKey.slice(0, colonIndex);
  const selectedVariant = colonIndex === -1 ? null : selectedAvatarKey.slice(colonIndex + 1);
  const variants = DICEBEAR_STYLES[selectedStyle]?.variants ?? [];

  const validation = schema.safeParse({ displayName });
  const isFormValid = validation.success;
  const fieldErrors = validation.success ? {} : z.flattenError(validation.error).fieldErrors;
  const isUnchanged = displayName === initialDisplayName && selectedAvatarKey === (initialAvatarKey ?? DEFAULT_AVATAR_STYLE);

  function visibleError(field: FieldName): string | undefined {
    if (!isTouched(field)) return undefined;
    return fieldErrors[field]?.[0];
  }

  function handleSubmit(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setSuccessMessage(null);

    if (!isFormValid || isUnchanged) return;

    startTransition(async () => {
      try {
        await authApi.updateProfile({ displayName, avatarKey: selectedAvatarKey });
        if (successTimerReference.current) clearTimeout(successTimerReference.current);
        setSuccessMessage("Saved");
        // Re-run the server layout so the top-right menu (name + avatar) reflects the change immediately.
        router.refresh();
        successTimerReference.current = setTimeout(() => setSuccessMessage(null), 3000);
      } catch (error_) {
        setSubmitError(
          error_ instanceof ApiError
            ? error_.message
            : "Failed to update display name. Please try again.",
        );
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Display Name</CardTitle>
        <CardDescription>Update your display name and choose an avatar.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} role="form" aria-label="Update display name">
          <div className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="displayName">Display name</Label>
              <Input
                id="displayName"
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                onBlur={() => touch("displayName")}
                aria-invalid={!!visibleError("displayName")}
                autoComplete="name"
              />
              {visibleError("displayName") && (
                <p role="alert" className="text-sm text-destructive">
                  {visibleError("displayName")}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Avatar style</Label>
              {/* Wraps rather than scrolls, so every style is in view and each label reads in full. */}
              <div className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-1.5">
                {Object.entries(DICEBEAR_STYLES).map(([key, entry]) => (
                  <Pressable
                    key={key}
                    aria-pressed={selectedStyle === key}
                    onClick={() => setSelectedAvatarKey(key)}
                    onPointerEnter={(event) => {
                      // Only a hovering pointer previews: a tap is a choice, not a look.
                      if (event.pointerType !== "touch") setHoveredStyle(key);
                    }}
                    onPointerLeave={() => setHoveredStyle((current) => (current === key ? null : current))}
                    onFocus={() => {
                      if (keyboardInUseReference.current) setFocusedStyle(key);
                    }}
                    // A key pressed on a tile a click focused fires no focus event, but the keyboard is now in use.
                    onKeyDown={() => {
                      if (keyboardInUseReference.current) setFocusedStyle(key);
                    }}
                    onBlur={() => setFocusedStyle((current) => (current === key ? null : current))}
                    className={`flex flex-col items-center gap-1 rounded-md border p-1.5 text-[11px] transition-colors hover:bg-accent ${
                      selectedStyle === key ? "border-primary bg-accent" : "border-border"
                    }`}
                  >
                    <Avatar avatarKey={key} displayName={previewName} size={32} motion={hoveredStyle === key || focusedStyle === key ? "always" : "still"} />
                    <span className="w-full text-center leading-tight">{entry.label}</span>
                  </Pressable>
                ))}
              </div>
            </div>

            {variants.length > 0 && (
              <div className="space-y-2">
                <Label>Variant</Label>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-2">
                  {variants.map((variant, index) => (
                    <Pressable
                      key={variant.id}
                      aria-label={`Variant ${index + 1}`}
                      tooltip={`Variant ${index + 1}`}
                      aria-pressed={selectedVariant === variant.id}
                      onClick={() => setSelectedAvatarKey(`${selectedStyle}:${variant.id}`)}
                      className={`flex justify-center rounded-md border p-1.5 transition-colors hover:bg-accent ${
                        selectedVariant === variant.id ? "border-primary bg-accent" : "border-border"
                      }`}
                    >
                      <Avatar avatarKey={`${selectedStyle}:${variant.id}`} displayName={previewName} size={40} motion="always" />
                    </Pressable>
                  ))}
                </div>
              </div>
            )}

            {submitError && (
              <p role="alert" className="text-sm text-destructive">
                {submitError}
              </p>
            )}
            {successMessage && (
              <p role="status" className="text-sm text-[hsl(var(--success))]">
                {successMessage}
              </p>
            )}
            <Button
              type="submit"
              busy={isPending}
              disabledReason={isUnchanged ? "Nothing has changed" : (!displayName || !isFormValid) && "Enter a valid display name first"}
            >
              {isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
