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
