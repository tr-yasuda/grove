export const javaIndexedValueHelper = String.raw`
final class GroveJavaIndexedValues {
  private static final String OBJECT = "Ljava/lang/Object;";
  private static final String OBJECT_ARRAY = "[" + OBJECT;
  private static final String IMMUTABLE_COLLECTIONS = "java.util.ImmutableCollections";

  record Page(int size, List<Value> values) {}

  static Page arrayPage(ArrayReference array, int size, int offset, int pageSize) {
    int count = Math.min(size - offset, pageSize);
    return new Page(size, count > 0 ? array.getValues(offset, count) : List.of());
  }

  static Page listPage(ObjectReference list, int offset, int pageSize) {
    var type = list.referenceType();
    return switch (type.name()) {
      case "java.util.ArrayList" -> isJavaBase(type) ? arrayListPage(list, type, offset, pageSize) : null;
      case IMMUTABLE_COLLECTIONS + "$List12" -> isJavaBase(type) ? list12Page(list, type, offset, pageSize) : null;
      case IMMUTABLE_COLLECTIONS + "$ListN" -> isJavaBase(type) ? listNPage(list, type, offset, pageSize) : null;
      default -> null;
    };
  }

  private static Page arrayListPage(ObjectReference list, ReferenceType type, int offset, int pageSize) {
    var sizeField = declaredField(type, "size", "I", false);
    var storageField = declaredField(type, "elementData", OBJECT_ARRAY, false);
    if (sizeField == null || storageField == null) return null;

    var fields = list.getValues(List.of(sizeField, storageField));
    var storage = objectArray(fields.get(storageField));
    if (!(fields.get(sizeField) instanceof IntegerValue size)
        || storage == null || size.value() < 0 || size.value() > storage.length()) return null;
    return arrayPage(storage, size.value(), offset, pageSize);
  }

  private static Page list12Page(ObjectReference list, ReferenceType type, int offset, int pageSize) {
    var firstField = declaredField(type, "e0", OBJECT, false);
    var secondField = declaredField(type, "e1", OBJECT, false);
    if (firstField == null || secondField == null || !firstField.isFinal() || !secondField.isFinal()) return null;

    var values = list.getValues(List.of(firstField, secondField));
    if (!(values.get(firstField) instanceof ObjectReference first)
        || !(values.get(secondField) instanceof ObjectReference second)) return null;
    var empty = list12EmptyMarker(type.virtualMachine());
    if (empty == null) return null;

    List<Value> elements = second.equals(empty) ? List.of(first) : List.of(first, second);
    int count = Math.min(elements.size() - offset, pageSize);
    return new Page(elements.size(), count > 0 ? elements.subList(offset, offset + count) : List.of());
  }

  private static ObjectReference list12EmptyMarker(VirtualMachine vm) {
    for (var owner : vm.classesByName(IMMUTABLE_COLLECTIONS)) {
      if (!owner.isPrepared() || !isJavaBase(owner)) continue;
      var emptyField = declaredField(owner, "EMPTY", OBJECT, true);
      if (emptyField != null && emptyField.isFinal() && owner.getValue(emptyField) instanceof ObjectReference marker) {
        return marker;
      }
    }
    return null;
  }

  private static Page listNPage(ObjectReference list, ReferenceType type, int offset, int pageSize) {
    var elements = declaredField(type, "elements", OBJECT_ARRAY, false);
    var allowNulls = declaredField(type, "allowNulls", "Z", false);
    if (elements == null || allowNulls == null || !elements.isFinal() || !allowNulls.isFinal()) return null;
    var storage = objectArray(list.getValue(elements));
    return storage == null ? null : arrayPage(storage, storage.length(), offset, pageSize);
  }

  private static ArrayReference objectArray(Value value) {
    if (value instanceof ArrayReference array && array.referenceType().signature().equals(OBJECT_ARRAY)) {
      return array;
    }
    return null;
  }

  private static boolean isJavaBase(ReferenceType type) {
    if (type.classLoader() != null || !type.virtualMachine().canGetModuleInfo()) return false;
    var module = type.module();
    return module != null && "java.base".equals(module.name());
  }

  private static Field declaredField(ReferenceType type, String name, String signature, boolean isStatic) {
    var field = type.fieldByName(name);
    if (field == null || !field.declaringType().equals(type)
        || !field.signature().equals(signature) || field.isStatic() != isStatic) return null;
    return field;
  }
}
`;
