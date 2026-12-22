/** Read the legacy details link syntax without following arbitrary paths. */
export const MAX_DETAIL_BYTES = 4096;
const TOPIC_PATH = /^topics\/auto-([\p{L}\p{N}_.-]{1,24})-[a-f0-9]{24}\.md$/u;

/** Screen the label separately. The host-generated suffix can make a short
 * label such as "sk-build" look like a long API key. */
export function topicLabel(path) {
	return TOPIC_PATH.exec(path)?.[1];
}

export function splitTopicLink(text) {
	const match = / \[details\]\(([^()]+)\)$/u.exec(text);
	return match && TOPIC_PATH.test(match[1]) ? { text: text.slice(0, match.index), path: match[1] } : { text };
}
