import { useMemo, useRef, useState } from 'react';
import { Dialog } from './Dialog';
import { Button } from './Button';
import { CheckboxIndicator } from './Toggle';
import { useToast } from './Toast';
import { SetFields, readSetEdit, setEditFrom, type SetEdit } from './SetFields';
import { SetValues } from './SetValues';
import { useSettings } from '@/app/hooks';
import type { ExerciseWithCategory } from '@/db/types';
import { weightUnitFor } from '@/ui/format';
import type { WeightUnit } from '@/domain/units';

export interface SelectableSet {
  key: string;
  metricWeight: number;
  reps: number;
  distanceMetres: number;
  durationSeconds: number;
  unit: number;
  /** Extra payload carried through to the caller (e.g. routine set id). */
  meta?: unknown;
}

export interface SelectableExercise {
  exercise: ExerciseWithCategory;
  sets: SelectableSet[];
}

/**
 * The set an edit (`SetFields`) saves over `set` (key and meta kept), or null when a box of the
 * edit must be refused; without an edit the set is saved as it is. Every caller of the fields must
 * go through this before writing, so what is typed and what is saved never diverge.
 */
export function setFromEdit(
  set: SelectableSet,
  edit: SetEdit | undefined,
  weightUnit: WeightUnit,
  metric: boolean,
): SelectableSet | null {
  if (!edit) return set;
  const values = readSetEdit(set, edit, weightUnit, metric);
  return values && { ...set, ...values };
}

/** Ignore an accidental second tap on the same row (or its exercise header) within this window. */
const RETOGGLE_GUARD_MS = 400;

/**
 * FitNotes' Copy Sets dialog (also behind Copy Workout and Log All): each exercise as an uppercase
 * band with the checkbox that includes all its sets at the right, its sets as the History tab's
 * number/unit rows each with its own checkbox at the right, and Cancel / Edit / Copy. Edit swaps
 * the rows for one "SET n" section per set with its boxes (`SetFields`) to change the values
 * first. Returns the selected (possibly edited) sets; an invalid edit of a selected set is refused
 * with the Track tab's toast and nothing is confirmed.
 */
export function SetSelectionDialog({
  open,
  onClose,
  title,
  exercises,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  exercises: SelectableExercise[];
  confirmLabel: string;
  onConfirm: (selected: { exercise: ExerciseWithCategory; set: SelectableSet }[]) => void;
}) {
  const settings = useSettings();
  const toast = useToast();
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [edits, setEdits] = useState<Map<string, SetEdit>>(new Map());
  const [editing, setEditing] = useState(false);
  const allKeys = useMemo(() => exercises.flatMap((e) => e.sets.map((s) => s.key)), [exercises]);
  // Reset the selection each time the dialog opens (state adjustment during render, per React docs).
  const [seenOpen, setSeenOpen] = useState(false);
  if (open && !seenOpen) {
    setSeenOpen(true);
    setChecked(new Set(allKeys));
    setEdits(new Map());
    setEditing(false);
  }
  if (!open && seenOpen) setSeenOpen(false);

  const lastSetToggle = useRef<Map<string, number>>(new Map());
  const lastExerciseToggle = useRef<Map<number, number>>(new Map());
  const close = () => {
    lastSetToggle.current.clear();
    lastExerciseToggle.current.clear();
    onClose();
  };

  const toggleSet = (exerciseId: number, key: string, timeStamp: number) => {
    if (timeStamp - (lastSetToggle.current.get(key) ?? -Infinity) < RETOGGLE_GUARD_MS) return;
    lastSetToggle.current.set(key, timeStamp);
    lastExerciseToggle.current.set(exerciseId, timeStamp);
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const toggleExercise = (ex: SelectableExercise, timeStamp: number) => {
    if (timeStamp - (lastExerciseToggle.current.get(ex.exercise.id) ?? -Infinity) < RETOGGLE_GUARD_MS) return;
    lastExerciseToggle.current.set(ex.exercise.id, timeStamp);
    for (const s of ex.sets) lastSetToggle.current.set(s.key, timeStamp);
    setChecked((prev) => {
      const next = new Set(prev);
      const all = ex.sets.every((s) => next.has(s.key));
      for (const s of ex.sets)
        if (all) next.delete(s.key);
        else next.add(s.key);
      return next;
    });
  };

  const confirm = () => {
    const out: { exercise: ExerciseWithCategory; set: SelectableSet }[] = [];
    for (const ex of exercises) {
      const wu = weightUnitFor(ex.exercise, settings);
      for (const s of ex.sets) {
        if (!checked.has(s.key)) continue;
        const set = setFromEdit(s, edits.get(s.key), wu, settings.metric);
        if (!set) {
          toast('Please enter valid values');
          setEditing(true);
          return;
        }
        out.push({ exercise: ex.exercise, set });
      }
    }
    onConfirm(out);
    close();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      flush
      actions={
        <>
          <Button variant="text" onClick={close}>
            Cancel
          </Button>
          <Button variant="text" onClick={() => setEditing((e) => !e)}>
            {editing ? 'Done' : 'Edit'}
          </Button>
          <Button onClick={confirm} disabled={checked.size === 0}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {exercises.length === 0 && (
        <div className="muted" style={{ padding: 16 }}>
          Nothing to select.
        </div>
      )}
      {exercises.map((ex) => {
        const wu = weightUnitFor(ex.exercise, settings);
        const allChecked = ex.sets.every((s) => checked.has(s.key));
        return (
          <div key={ex.exercise.id} className="set-select">
            <button
              type="button"
              role="checkbox"
              aria-checked={allChecked}
              className="set-select__exercise"
              onClick={(e) => toggleExercise(ex, e.timeStamp)}
            >
              <span className="set-select__name">{ex.exercise.name}</span>
              <CheckboxIndicator checked={allChecked} />
            </button>
            {ex.sets.map((s, i) => {
              const edit = edits.get(s.key);
              const cur = setFromEdit(s, edit, wu, settings.metric);
              const isChecked = checked.has(s.key);
              return editing ? (
                <section key={s.key} className="set-dialog__section">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isChecked}
                    aria-label={`Include set ${i + 1}`}
                    className="set-dialog__section-head set-select__head"
                    onClick={(e) => toggleSet(ex.exercise.id, s.key, e.timeStamp)}
                  >
                    <span className="set-dialog__section-name">Set {i + 1}</span>
                    <CheckboxIndicator checked={isChecked} />
                  </button>
                  <SetFields
                    exercise={ex.exercise}
                    edit={edit ?? setEditFrom(s, wu, settings.metric)}
                    onChange={(e) => setEdits((m) => new Map(m).set(s.key, e))}
                  />
                </section>
              ) : (
                <button
                  key={s.key}
                  type="button"
                  role="checkbox"
                  aria-checked={isChecked}
                  className="set-row set-select__set"
                  onClick={(e) => toggleSet(ex.exercise.id, s.key, e.timeStamp)}
                >
                  <span className="set-row__value">
                    {cur ? (
                      <SetValues set={cur} typeId={ex.exercise.typeId} weightUnit={wu} settings={settings} />
                    ) : (
                      <span className="set-select__invalid">Invalid values</span>
                    )}
                  </span>
                  <CheckboxIndicator checked={isChecked} />
                </button>
              );
            })}
          </div>
        );
      })}
    </Dialog>
  );
}
