import { useState } from "preact/hooks";
import type { CheckpointApp } from "../app/App";
import { TAG_DEPTH_MESSAGE, hasAllowedTagDepth, isValidTagKey, normalizeTagKey, resolveTagName, tagLabel, tagNameRefusal, tagNameTextProblem, tagNamesOf, tagsByLabel } from "../domain/tags";
import { Icon, SrOnly } from "./common";
import type { UiHost } from "./host";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";
import { OptionList } from "./OptionList";
import { QaIcon, type SetIcon } from "./quickadd/QaIcon";

interface TagEntryProps {
	app: CheckpointApp;
	/** The keys of the tags set. */
	value: string[];
	onChange: (keys: string[]) => void;
	onError: (err: unknown) => void;
}

/** A tag being typed: existing tags resolve case-insensitively, and a new one is made only when asked for. */
function useTagEntry({ app, value, onChange, onError }: TagEntryProps) {
	const [text, setText] = useState("");
	const tags = app.store.state.tags;
	const typed = normalizeTagKey(text);
	// A tag by its full key or by its own name (`calls` for `home/calls`); the parent of a tag is not a tag.
	const resolved = typed === "" ? null : resolveTagName(tagNamesOf(tags), typed);
	const found = resolved !== null && tags.has(resolved) ? resolved : null;
	const key = found ?? typed;
	const exists = found !== null;
	const validKey = isValidTagKey(key);
	const tooDeep = validKey && !hasAllowedTagDepth(key);
	// A name is used once, whatever its parent.
	const refusal = key !== "" && !exists && validKey && !tooDeep ? tagNameRefusal(tags, key) : null;
	const canCreate = key !== "" && !exists && validKey && !tooDeep && refusal === null;

	const add = (k: string) => {
		if (!value.includes(k)) onChange([...value, k]);
		setText("");
	};
	const create = async () => {
		try {
			const tag = await app.tags.create(text);
			add(tag.key);
		} catch (err) {
			onError(err);
		}
	};
	/** Enter adds the tag typed in full, or makes it. */
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.isComposing || e.key !== "Enter" || key === "") return;
		e.preventDefault();
		e.stopPropagation();
		if (exists) add(key);
		else if (canCreate) void create();
	};
	return {
		text,
		setText,
		typed,
		key,
		exists,
		canCreate,
		/** Why what is typed is no tag and cannot become one. */
		problem: key === "" || exists || canCreate ? null : tooDeep ? TAG_DEPTH_MESSAGE : (refusal ?? tagNameTextProblem(typed, true)),
		/** The tags that can still be added. */
		others: tagsByLabel(tags).filter((t) => !value.includes(t.tag.key)),
		add,
		create,
		onKeyDown,
	};
}

/** Tag chips plus an input, in Quick Add's "All fields". */
export function TagInput(props: TagEntryProps & { setIcon: SetIcon }) {
	const { app, value } = props;
	const entry = useTagEntry(props);
	const listId = useUniqueId("cp-tags");
	const tags = app.store.state.tags;
	return (
		<div class="cp-tag-input">
			<div class="cp-chips">
				{value.map((k) => (
					<span key={k} class={`cp-chip cp-tag cp-tag-${tags.get(k)?.color ?? "none"}`}>
						@{tagLabel(tags, k)}
						<button
							type="button"
							class="cp-chip-remove"
							aria-label={`Remove tag ${tagLabel(tags, k)}`}
							onClick={() => props.onChange(value.filter((x) => x !== k))}
						>
							<QaIcon setIcon={props.setIcon} name={ICON.close} />
						</button>
					</span>
				))}
			</div>
			<div class="cp-tag-entry">
				<input
					type="text"
					list={listId}
					placeholder="Add tag"
					aria-label="Add tag"
					value={entry.text}
					onInput={(e) => entry.setText(e.currentTarget.value)}
					onKeyDown={entry.onKeyDown}
				/>
				<datalist id={listId}>
					{entry.others.map((t) => (
						// The label is what is inserted; the full path as the option's label lets a typed path find it.
						<option key={t.tag.key} value={t.label} label={t.tag.displayName} />
					))}
				</datalist>
				{entry.exists && (
					<button type="button" onClick={() => entry.add(entry.key)}>
						Add
					</button>
				)}
				{entry.canCreate && (
					<button type="button" onClick={() => void entry.create()}>
						New tag: {entry.key}
					</button>
				)}
				{entry.problem !== null && <span class="cp-hint">{entry.problem}</span>}
			</div>
		</div>
	);
}

/** No tag has this key. */
const NEW_TAG = "+";

/** The same entry in a popover of the task details: a field, and the tags it finds to pick one of. */
export function TagPicker(props: TagEntryProps & { host: UiHost; titleId: string }) {
	const { host, titleId } = props;
	const entry = useTagEntry(props);
	const { typed, key, canCreate } = entry;
	// The task's own tags are not offered, so typing one would leave the popover empty without a word.
	const hint = entry.exists && props.value.includes(key) ? "Already on this task" : entry.problem;
	const options = entry.others.filter((t) => t.tag.key.includes(typed)).map((t) => ({ id: t.tag.key, label: `@${t.label}`, title: t.tag.displayName }));
	return (
		<div
			class="cp-tag-picker"
			onKeyDown={(e) => {
				if (e.key !== "ArrowDown" || e.isComposing) return;
				e.preventDefault();
				e.currentTarget.querySelector<HTMLElement>('[role="option"]')?.focus();
			}}
		>
			<SrOnly id={titleId}>Add tag</SrOnly>
			<label class="cp-details-field">
				<Icon host={host} icon={ICON.tag} />
				<input type="text" placeholder="Add tag" aria-label="Tag name" value={entry.text} onInput={(e) => entry.setText(e.currentTarget.value)} onKeyDown={entry.onKeyDown} />
			</label>
			{hint !== null && <p class="cp-hint cp-details-field-hint">{hint}</p>}
			{(canCreate || options.length > 0) && (
				<OptionList
					options={canCreate ? [...options, { id: NEW_TAG, label: `New tag: ${key}`, title: key, icon: <Icon host={host} icon={ICON.add} /> }] : options}
					value={null}
					labelledBy={titleId}
					onPick={(id) => (id === NEW_TAG ? void entry.create() : entry.add(id))}
				/>
			)}
		</div>
	);
}
