import os as _os
from pathlib import Path as _Path

from .__version__ import __description__, __title__, __version__
JS_SCRIPT_PATH = _Path(__file__).resolve().parent / 'js'
from .data import StreamData
from .platforms.douyin.live_stream import DouyinLiveStream
from .platforms.douyu.live_stream import DouyuLiveStream
from .platforms.huya.live_stream import HuyaLiveStream
from .platforms.kuaishou.live_stream import KwaiLiveStream

__all__ = [
    "DouyinLiveStream", "DouyuLiveStream", "HuyaLiveStream", "KwaiLiveStream",
    "StreamData", "__description__", "__title__", "__version__",
]
