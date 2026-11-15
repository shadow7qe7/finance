"""Bounded, expiring in-memory jobs; no user preferences or results on disk."""
from copy import deepcopy
import queue
import threading
import time
from uuid import uuid4
from . import execute
from .schema import request
from .engine import Cancelled


class Jobs:
    def __init__(self, root, runner=execute, ttl=1800):
        self.root, self.runner, self.ttl = root, runner, ttl
        self.lock = threading.RLock()
        self.jobs = {}
        self.queue = queue.Queue(maxsize=4)
        self.thread = threading.Thread(target=self._worker, name='backtest-worker', daemon=True)
        self.thread.start()

    def _clean(self):
        now = time.monotonic()
        for key in list(self.jobs):
            job = self.jobs[key]
            if job['status'] in ['completed','failed','cancelled'] and now-job['_updated'] > self.ttl:
                del self.jobs[key]
        completed = [k for k,v in self.jobs.items() if v['status'] == 'completed']
        for key in completed[:-3]:
            del self.jobs[key]
        # Failed/cancelled status is small and should remain observable even
        # when several queued jobs finish together.
        terminal = [k for k,v in self.jobs.items() if v['status'] in ['failed','cancelled']]
        for key in terminal[:-32]:
            del self.jobs[key]

    def submit(self, payload):
        spec = request(payload)
        with self.lock:
            self._clean()
            if sum(j['status'] in ['running','queued','cancelling'] for j in self.jobs.values()) >= 4:
                raise ValueError('작업 대기열이 가득 찼습니다. 기존 작업을 완료하거나 취소하세요.')
            key = uuid4().hex
            self.jobs[key] = dict(id=key, status='queued', progress={}, result=None, error=None,
                                 _cancel=threading.Event(), _updated=time.monotonic(), _spec=spec)
            self.queue.put_nowait(key)
            return dict(id=key, status='queued')

    def get(self, key):
        with self.lock:
            self._clean()
            if key not in self.jobs:
                raise LookupError('작업이 없거나 만료되었습니다. 다시 실행하세요.')
            return deepcopy({k:v for k,v in self.jobs[key].items() if not k.startswith('_')})

    def cancel(self, key):
        with self.lock:
            if key not in self.jobs:
                raise LookupError('작업이 없거나 만료되었습니다.')
            job = self.jobs[key]
            job['_cancel'].set()
            if job['status'] in ['queued','running']:
                job['status'] = 'cancelling'
            return dict(id=key, status=job['status'])

    def close(self):
        with self.lock:
            for job in self.jobs.values():
                job['_cancel'].set()

    def _worker(self):
        while True:
            key = self.queue.get()
            try:
                with self.lock:
                    job = self.jobs.get(key)
                    if not job:
                        continue
                    event, spec = job['_cancel'], job['_spec']
                    job['status'] = 'running'
                if event.is_set():
                    raise Cancelled()
                def progress(value):
                    with self.lock:
                        job['progress'] = value
                        job['_updated'] = time.monotonic()
                result = self.runner(self.root, spec, event, progress)
                with self.lock:
                    if event.is_set():
                        raise Cancelled()
                    job['result'], job['status'] = result, 'completed'
            except Cancelled:
                with self.lock:
                    job['status'] = 'cancelled'
            except Exception as exc:
                with self.lock:
                    job['error'] = str(exc) if isinstance(exc, (ValueError, OSError)) else '계산 중 오류가 발생했습니다: '+type(exc).__name__
                    job['status'] = 'failed'
            finally:
                with self.lock:
                    if key in self.jobs:
                        self.jobs[key]['_updated'] = time.monotonic()
                self.queue.task_done()
