"""Check reproducible builds and the boundary between development files and the XPI."""
import json
from pathlib import Path
import re
import runpy
import shutil
import tempfile
from unittest.mock import patch
import zipfile

root = Path(__file__).resolve().parents[1]


def build(work, platform):
    class Entry(zipfile.ZipInfo):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.create_system = platform

    with patch.object(zipfile, 'ZipInfo', Entry):
        runpy.run_path(str(work / 'scripts/build.py'))
    return next((work / 'dist').glob('*.xpi')).read_bytes()


with tempfile.TemporaryDirectory() as directory:
    work = Path(directory)
    shutil.copytree(root / 'addon', work / 'addon')
    (work / 'scripts').mkdir()
    for name in ('scripts/build.py', 'package.json', 'CHANGELOG.md', 'README.md', 'LICENSE'):
        shutil.copyfile(root / name, work / name)
    if build(work, 0) != build(work, 3):
        raise AssertionError('XPI differs between DOS and Unix ZIP defaults')
    print('B1: identical XPI bytes under DOS and Unix ZIP defaults')
    extra = work / 'addon/content/debug.log'
    extra.write_bytes(b'unexpected test file')
    try:
        build(work, 3)
    except SystemExit as exc:
        if 'debug.log' not in str(exc):
            raise
    else:
        raise AssertionError('Unexpected file accepted into XPI')
    extra.unlink()
    with zipfile.ZipFile(next((work / 'dist').glob('*.xpi'))) as package:
        expected = {file.relative_to(work / 'addon').as_posix() for file in (work / 'addon').rglob('*') if file.is_file()}
        expected.update({'LICENSE', 'README.md', 'CHANGELOG.md'})
        assert sorted(package.namelist()) == sorted(expected)
        for name in ('README.md', 'CHANGELOG.md'):
            assert package.read(name) == (work / name).read_bytes()
        assert all(item.compress_type == zipfile.ZIP_STORED for item in package.infolist())
        print('B2: rejected unlisted input without changing the previous package')

        manifest = json.loads(package.read('manifest.json'))
        assert manifest['default_locale'] == 'en'
        token = re.fullmatch(r'__MSG_(\w+)__', manifest['description'])
        assert token, 'The plugin manager description must use a message key'
        descriptions = {}
        for locale in ('en', 'zh_CN'):
            messages = json.loads(package.read(f'_locales/{locale}/messages.json').decode('utf-8'))
            text = messages[token[1]]['message']
            assert text.strip() and '__MSG_' not in text, locale
            descriptions[locale] = text
        assert 'export' in descriptions['en'].lower()
        assert '导出' in descriptions['zh_CN']
    print('B3: packaged plugin descriptions resolve in both Suppl languages')

    # A live documentation correction must not change the released binary.
    # For a version without archived inputs the ordinary build above still
    # reads the root files. Exercise both paths with synthetic documents.
    archived = work / 'packaging' / ('v' + manifest['version'])
    archived.mkdir(parents=True)
    for name in ('README.md', 'CHANGELOG.md'):
        (archived / (name + '.in')).write_bytes(('published ' + name).encode())
    notes = '### English\n\n- Corrected text.\n\n### 简体中文\n\n- 更正文案。\n'
    (work / 'CHANGELOG.md').write_text(
        f"## [{manifest['version']}] - 2026-01-01\n\n{notes}\n## [0.0.1]\n\nOlder notes.\n",
        encoding='utf-8')
    original = build(work, 3)
    (work / 'README.md').write_bytes(b'new home page')
    assert build(work, 0) == original
    with zipfile.ZipFile(next((work / 'dist').glob('*.xpi'))) as package:
        assert package.read('README.md') == b'published README.md'
        assert package.read('CHANGELOG.md') == b'published CHANGELOG.md'
    assert (work / 'dist/release-notes.md').read_text(encoding='utf-8') == notes
    print('B4: archived package documents and live release notes remain independent')
