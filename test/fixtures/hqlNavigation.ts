export const hqlQueriesPath = "catalog/src/main/java/shop/BookQueries.java";
export const hqlEntityPath = "catalog/src/main/java/shop/Book.java";
export const hqlQueriesJava = `package shop;
import org.hibernate.annotations.NamedQuery;
@NamedQuery(name = "Book.search", query = "from CatalogBook b where b.title ilike :pattern")
@jakarta.persistence.Entity
public class BookQueries {
  @jakarta.persistence.Id Long id;
}
`;
export const hqlEntityJava = `package shop;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
@Entity(name = "CatalogBook")
@Table(name = "books")
public class Book {
  @Id Long id;
  @Column(name = "book_title")
  String title;
}
`;
