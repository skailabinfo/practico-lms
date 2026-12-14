export type EnrollmentMode = 'enroll'|'profile';

export function enrollmentExample(endpoint:string,mode:EnrollmentMode,courseId?:string|null,groupId?:string|null) {
  const payload={
    mode,orderId:'shop:order-1042',name:'Анна Соколова',email:'anna@example.com',
    ...(mode==='enroll' && courseId && groupId ? {courseId,groupId} : {}),
  };
  const json=JSON.stringify(payload,null,2);
  const curl=[
    "curl --request POST '"+endpoint+"'",
    '  --header "Authorization: Bearer $PRACTICO_ENROLLMENT_KEY"',
    "  --header 'Content-Type: application/json'",
    "  --data '"+json+"'",
  ].join(' \\\n');
  return {json,curl};
}
