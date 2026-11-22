import { historyReader,MissingObject } from './reader.js';
import { query } from './query.js';

self.onmessage = async ({data:{route,search}}) => {
  async function read(key) {
    const url = key==='securities' ? '/api/securities' : '/api/history-data?' + new URLSearchParams({key});
    const response = await fetch(url);
    if (response.status===404) throw new MissingObject('게시 목록이 갱신되었습니다. 다시 조회하세요.');
    if (!response.ok) throw Error('게시 데이터를 불러오지 못했습니다. 다시 시도하세요.');
    return response;
  }
  try {
    const run = () => query(route,new URLSearchParams(search),historyReader(read));
    let result;
    try {result=await run();} catch(error) {
      if (!(error instanceof MissingObject)) throw error;
      result=await run();
    }
    self.postMessage({result});
  } catch(error) {self.postMessage({error:error.message});}
};
