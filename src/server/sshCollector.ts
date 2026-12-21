/**
 * Run with python3 -I -B - over SSH. Keep selection on the source device so
 * even transient network buffers contain only the fields used for accounting.
 * Preserve file boundaries, event order and counters for the local parsers.
 */
export const SSH_COLLECTOR = String.raw`
import hashlib, json, os, sys
from pathlib import Path

CODEX = ('input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens')
CLAUDE = ('input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens')

def obj(value):
    return value if isinstance(value, dict) else {}

def text(value):
    return value if isinstance(value, str) else ''

def counts(value, keys):
    data = obj(value)
    return {k: data[k] for k in keys if type(data.get(k)) is int and 0 <= data[k] <= 9007199254740991}

def project_name(row):
    return os.path.basename(text(row.get('cwd')).replace('\\', '/').rstrip('/'))

def records(path, agent):
    with path.open('rb') as source:
        for raw in source:
            # Avoid decoding large tool outputs and conversation history.
            if agent == 'codex':
                if b'token_count' not in raw and b'turn_context' not in raw and b'session_meta' not in raw:
                    continue
            elif b'"usage"' not in raw:
                continue
            try:
                yield obj(json.loads(raw))
            except (ValueError, RecursionError):
                continue

def codex(path):
    meta, lines, model, has_usage = {}, [], '', False
    for row in records(path, 'codex'):
        kind = row.get('type')
        data = obj(row.get('payload'))
        if kind == 'session_meta':
            meta = {'id': text(data.get('id')), 'cwd': project_name(data) or 'unknown'}
            if text(data.get('timestamp')):
                meta['timestamp'] = data['timestamp']
            subagent = obj(obj(data.get('source')).get('subagent'))
            if data.get('forked_from_id') or 'thread_spawn' in subagent:
                meta['forked_from_id'] = 'fork'
        elif kind == 'turn_context':
            new_model = text(data.get('model'))
            if new_model and new_model != model:
                model = new_model
                lines.append({'type': 'turn_context', 'payload': {'model': model}})
        elif kind == 'event_msg' and data.get('type') == 'token_count' and text(row.get('timestamp')):
            info = obj(data.get('info'))
            usage = {}
            for key in ('total_token_usage', 'last_token_usage'):
                values = counts(info.get(key), CODEX)
                if values:
                    usage[key] = values
            if usage:
                has_usage = True
                lines.append({'type': 'event_msg', 'timestamp': row['timestamp'],
                              'payload': {'type': 'token_count', 'info': usage}})
    if meta.get('id') and has_usage:
        lines.insert(0, {'type': 'session_meta', 'payload': meta})
        return {'agent': 'codex', 'project': meta['cwd'], 'lines': lines}

def claude(path, fallback):
    project, lines = '', []
    for row in records(path, 'claude'):
        if row.get('type') != 'assistant' or not text(row.get('timestamp')):
            continue
        message = obj(row.get('message'))
        raw = obj(message.get('usage'))
        usage = counts(raw, CLAUDE)
        if not usage:
            continue
        project = project or project_name(row)
        creation = counts(raw.get('cache_creation'), ('ephemeral_1h_input_tokens',))
        if creation:
            usage['cache_creation'] = creation
        clean = {k: message[k] for k in ('id', 'model') if text(message.get(k))}
        clean['usage'] = usage
        line = {'type': 'assistant', 'timestamp': row['timestamp'], 'message': clean}
        session = text(row.get('sessionId')) or text(row.get('session_id'))
        if session:
            line['sessionId'] = session
        if text(row.get('requestId')):
            line['requestId'] = row['requestId']
        lines.append(line)
    if lines:
        return {'agent': 'claude', 'project': project or fallback, 'lines': lines}

def unreadable(error):
    # Abort a partial walk rather than replacing a complete snapshot with it.
    raise error

def files(home, directory):
    root = home / directory
    if home.is_symlink() or root.is_symlink() or not root.exists():
        return
    for parent, dirs, names in os.walk(root, onerror=unreadable):
        dirs.sort()
        for name in sorted(names):
            if name.endswith('.jsonl'):
                path = Path(parent) / name
                if not path.is_symlink() and path.is_file():
                    yield path

codex_home = Path(os.getenv('CODEX_HOME') or '~/.codex').expanduser()
claude_home = Path(os.getenv('CLAUDE_CONFIG_DIR') or '~/.claude').expanduser()
manifest = hashlib.sha256(b'tokendash-usage-v1')
sources = []
for home, directory in ((codex_home, 'sessions'), (codex_home, 'archived_sessions'), (claude_home, 'projects')):
    for path in files(home, directory):
        stat = path.stat()
        manifest.update(json.dumps([str(path), stat.st_size, stat.st_mtime_ns]).encode())
        sources.append((home, directory, path))

source = manifest.hexdigest()
if source == globals().get('PREVIOUS'):
    print(json.dumps({'source': source, 'unchanged': True}))
    sys.exit(0)

sys.stdout.write('{"source":"' + source + '","files":[')
separator = ''
for home, directory, path in sources:
    if directory == 'projects':
        relative = path.relative_to(home / directory)
        # Claude can encode the entire working directory in this folder name.
        folder = relative.parts[0] if len(relative.parts) > 1 else ''
        fallback = folder if folder and not folder.startswith('-') and folder[1:3] != '--' else 'unknown'
        entry = claude(path, fallback)
    else:
        entry = codex(path)
    if entry:
        sys.stdout.write(separator + json.dumps(entry, separators=(',', ':')))
        separator = ','
sys.stdout.write(']}')
`;
