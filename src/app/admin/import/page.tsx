import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { JsonImportForm } from '@/components/admin/ingestion/JsonImportForm';

export default function AdminImportPage() {
  return (
    <>
      <AdminPageHeader
        eyebrow="MANUAL INGESTION"
        title={'JSON \u5bfc\u5165'}
        description={
          '\u7528\u4e8e\u5bfc\u5165 ChatGPT \u8865\u6f0f\u6216\u79bb\u7ebf Worker \u4ea7\u751f\u7684 ingestion v1 \u6570\u636e\u3002\u5bfc\u5165\u53ea\u521b\u5efa\u5f85\u5ba1\u6838\u8349\u7a3f\uff0c\u4e0d\u4f1a\u53d1\u5e03\u6b63\u5f0f\u5185\u5bb9\u3002'
        }
      />
      <JsonImportForm />
    </>
  );
}
