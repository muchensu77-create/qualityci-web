# 用本机文件代替下载，跑一遍扣子里读文件的节点：python3 agent_read.py 文件...
import asyncio, json, sys, types

files = sys.argv[1:]


class Reply:
    def __init__(self, path):
        self.status_code, self.content = 200, open(path, 'rb').read()


async def get(link, timeout=None):
    return Reply(files[int(link.split('/')[3])])

sys.modules['requests_async'] = types.SimpleNamespace(get=get)
scope = {'Args': object, 'Output': dict}
exec(open(sys.path[0] + '/../agent/read_file.py', encoding='utf-8').read(), scope)
links = [f"https://x.test/{i}/a?x-wf-file_name={path.rsplit('/', 1)[-1]}" for i, path in enumerate(files)]
print(json.dumps(asyncio.run(scope['main'](types.SimpleNamespace(params={'file': links[0] if len(links) == 1 else links}))), ensure_ascii=False))
