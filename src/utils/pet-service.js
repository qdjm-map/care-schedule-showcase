// utils/pet-service.js —— 桩（stub）
//
// 真实项目里这三个方法走内部封装的请求层（统一鉴权头、超时、重试、错误码归一）。
// 展示仓库不携带后端与鉴权实现，这里只保留**签名与返回结构**，
// 让 care-record 组件可以原样编译、也可以被替换为你自己的实现。
//
// 约定（组件依赖的契约，改这三个方法时不要动结构）：
//   getPetRecords(petId, types) -> Promise<{ data: Array<Record> }>
//     Record = { id, type, note, recorded_at | created_at }
//     types 可以是数组，需要后端按 `type=a,b,c` 一次取回——
//     ★ 不要拆成三次请求：三次各拿各的 LIMIT，混排后的条数就不对了。
//   addPetRecord(petId, payload) -> Promise<any>
//   deletePetRecord(petId, id)   -> Promise<any>

function notWired(name) {
  return Promise.reject(
    new Error('[pet-service stub] ' + name + ' 未接入后端：请替换 src/utils/pet-service.js 为你的实现')
  );
}

function getPetRecords(petId, types) {
  return notWired('getPetRecords');
}

function addPetRecord(petId, payload) {
  return notWired('addPetRecord');
}

function deletePetRecord(petId, id) {
  return notWired('deletePetRecord');
}

module.exports = {
  getPetRecords: getPetRecords,
  addPetRecord: addPetRecord,
  deletePetRecord: deletePetRecord
};
