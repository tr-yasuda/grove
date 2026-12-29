export const namedQueryRepository = `package shop;
import jakarta.data.repository.By;
import jakarta.data.repository.Find;
import jakarta.data.repository.Param;
import jakarta.data.repository.Query;
import jakarta.data.repository.Repository;

@Repository public interface InvoiceRepository {
  @Find Invoice lookup(@By("invoiceNumber") String number);
  @Query("where invoiceNumber = :number")
  Invoice lookupByQuery(@Param("number") String invoiceNumber);
}
`;

export const relatedInvoice = `package shop;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;

@Entity public class Invoice {
  @Id private Long id;
  @ManyToOne(fetch = FetchType.LAZY, optional = false)
  @JoinColumn(name = "customer_id", nullable = false)
  private Customer customer;
  @Column(name = "invoice_no") private String invoiceNumber;
}
`;

export const invoiceCustomer = `package shop;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;

@Entity public class Customer {
  @Id private Long id;
}
`;

export const enumeratedInvoice = relatedInvoice
  .replace(
    "import jakarta.persistence.Entity;",
    `import jakarta.persistence.Entity;
import jakarta.persistence.Enumerated;
import jakarta.persistence.EnumType;`,
  )
  .replace(
    '  @Column(name = "invoice_no")',
    `  enum Status { OPEN, PAID }
  @Enumerated(EnumType.STRING) private Status status;
  @Column(name = "invoice_no")`,
  );
